#!/usr/bin/env python3
"""Раздаёт каталог вьювера.

Страницы открываются всегда. Авторский режим — после верного пароля (cookie).
Лайки стилей хранятся на сервере; читать может любой, писать — только автор.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
import time
from http import HTTPStatus
from http.cookies import SimpleCookie
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

PASSWORD = os.environ.get("HOUSE_VIEWER_PASSWORD", "")
if not PASSWORD:
    raise SystemExit("HOUSE_VIEWER_PASSWORD is not set")

HOST = "0.0.0.0"
PORT = 8766
COOKIE_NAME = "house_author"
TOKEN_TTL_SEC = 60 * 60 * 24 * 30
ROOT = Path.cwd().resolve()
LIKES_PATH = ROOT / "data" / "style-likes.json"
FURNITURE_DIR = ROOT / "data" / "furniture"
FURNITURE_META_PATH = ROOT / "furniture" / "model-meta.json"
FURNITURE_CATALOG_PATH = ROOT / "furniture" / "catalog.json"
THUMBS_DIR = ROOT / "style-thumbs"
SAFE_CATALOG_ID = __import__("re").compile(r"^[A-Za-z][A-Za-z0-9]{0,15}$")
TV_EXTS = {".gif", ".mp4", ".webm", ".mov", ".m4v"}


def resolve_media_dir(*names: str) -> Path | None:
    for name in names:
        for cand in (ROOT / name, ROOT.parent / name):
            try:
                if cand.is_dir():
                    return cand.resolve()
            except OSError:
                continue
    return None


def resolve_tv_dir() -> Path | None:
    return resolve_media_dir("tv")


def resolve_monitors_dir() -> Path | None:
    return resolve_media_dir("monitors")


def list_media_files(media_dir: Path | None) -> list[str]:
    if media_dir is None:
        return []
    out = []
    try:
        for p in sorted(media_dir.iterdir()):
            if not p.is_file():
                continue
            if p.suffix.lower() not in TV_EXTS:
                continue
            if p.name.startswith("."):
                continue
            out.append(p.name)
    except OSError:
        return []
    return out


def list_tv_files() -> list[str]:
    return list_media_files(resolve_tv_dir())


def list_monitors_files() -> list[str]:
    return list_media_files(resolve_monitors_dir())
SECRET = hashlib.sha256(f"house-author:{PASSWORD}".encode("utf-8")).digest()
SAFE_THUMB = __import__("re").compile(r"^[A-Za-z0-9._-]{1,64}$")
SAFE_VARIANT = __import__("re").compile(r"^[A-Za-z0-9._-]{1,32}$")


def b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def b64url_decode(text: str) -> bytes:
    pad = "=" * (-len(text) % 4)
    return base64.urlsafe_b64decode(text + pad)


def make_token(now: int | None = None) -> str:
    issued = int(now if now is not None else time.time())
    payload = str(issued).encode("ascii")
    sig = hmac.new(SECRET, payload, hashlib.sha256).digest()
    return f"{b64url(payload)}.{b64url(sig)}"


def token_ok(token: str) -> bool:
    try:
        payload_b64, sig_b64 = token.split(".", 1)
        payload = b64url_decode(payload_b64)
        expected = hmac.new(SECRET, payload, hashlib.sha256).digest()
        if not hmac.compare_digest(expected, b64url_decode(sig_b64)):
            return False
        issued = int(payload.decode("ascii"))
    except (ValueError, UnicodeDecodeError):
        return False
    return 0 <= time.time() - issued <= TOKEN_TTL_SEC


def read_likes() -> dict:
    try:
        raw = json.loads(LIKES_PATH.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}
    except (OSError, json.JSONDecodeError):
        return {}
    if not isinstance(raw, dict):
        return {}
    out = {}
    for key, value in raw.items():
        if not isinstance(key, str) or not key:
            continue
        level = int(value) if isinstance(value, (int, float, str)) else 0
        if level in (1, 2, 3):
            out[key] = level
    return out


def write_likes(data: dict) -> None:
    LIKES_PATH.parent.mkdir(parents=True, exist_ok=True)
    clean = {}
    for key, value in data.items():
        if not isinstance(key, str) or not key:
            continue
        level = int(value)
        if level in (1, 2, 3):
            clean[key] = level
    tmp = LIKES_PATH.with_suffix(".tmp")
    tmp.write_text(json.dumps(clean, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    tmp.replace(LIKES_PATH)


def furniture_path(variant: str) -> Path | None:
    if not SAFE_VARIANT.match(variant):
        return None
    return FURNITURE_DIR / f"{variant}.json"


def read_furniture(variant: str) -> dict:
    path = furniture_path(variant)
    if path is None:
        return {"v": 1, "items": []}
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {"v": 1, "items": []}
    except (OSError, json.JSONDecodeError):
        return {"v": 1, "items": []}
    if not isinstance(raw, dict):
        return {"v": 1, "items": []}
    items = raw.get("items", [])
    if not isinstance(items, list):
        items = []
    return {"v": int(raw.get("v") or 1), "items": items}


def write_furniture(variant: str, data: dict) -> dict | None:
    path = furniture_path(variant)
    if path is None:
        return None
    items = data.get("items", [])
    if not isinstance(items, list):
        return None
    if len(json.dumps(items)) > 900_000:
        return None
    payload = {"v": int(data.get("v") or 1), "items": items}
    FURNITURE_DIR.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)
    return payload


def read_furniture_meta() -> dict:
    try:
        raw = json.loads(FURNITURE_META_PATH.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {"v": 1, "models": {}}
    except (OSError, json.JSONDecodeError):
        return {"v": 1, "models": {}}
    if not isinstance(raw, dict):
        return {"v": 1, "models": {}}
    models = raw.get("models", {})
    if not isinstance(models, dict):
        models = {}
    return {
        "v": int(raw.get("v") or 1),
        "updated": raw.get("updated"),
        "models": models,
    }


def read_furniture_catalog() -> dict:
    try:
        raw = json.loads(FURNITURE_CATALOG_PATH.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {"license": "", "credit": "", "groups": [], "items": []}
    except (OSError, json.JSONDecodeError):
        return {"license": "", "credit": "", "groups": [], "items": []}
    if not isinstance(raw, dict):
        return {"license": "", "credit": "", "groups": [], "items": []}
    items = raw.get("items", [])
    if not isinstance(items, list):
        items = []
    return {
        "license": raw.get("license") or "",
        "credit": raw.get("credit") or "",
        "groups": raw.get("groups") if isinstance(raw.get("groups"), list) else [],
        "items": items,
    }


def patch_catalog_block_walk(data: dict) -> dict | None:
    """Обновить blockWalk у позиций каталога (непроходимая мебель для маски)."""
    if not isinstance(data, dict):
        return None
    patches: dict[str, bool] = {}
    if isinstance(data.get("id"), str) and data["id"]:
        patches[data["id"]] = bool(data.get("blockWalk"))
    raw_items = data.get("items")
    if isinstance(raw_items, dict):
        for mid, val in raw_items.items():
            if isinstance(mid, str) and mid:
                patches[mid] = bool(val)
    elif isinstance(raw_items, list):
        for entry in raw_items:
            if not isinstance(entry, dict):
                continue
            mid = entry.get("id")
            if isinstance(mid, str) and mid:
                patches[mid] = bool(entry.get("blockWalk"))
    if not patches:
        return None
    for mid in patches:
        if not SAFE_CATALOG_ID.match(mid):
            return None
    catalog = read_furniture_catalog()
    by_id = {}
    for item in catalog["items"]:
        if isinstance(item, dict) and isinstance(item.get("id"), str):
            by_id[item["id"]] = item
    changed = []
    for mid, block in patches.items():
        item = by_id.get(mid)
        if not item:
            continue
        if block:
            item["blockWalk"] = True
        else:
            item.pop("blockWalk", None)
        changed.append({"id": mid, "blockWalk": bool(block)})
    if not changed:
        return None
    FURNITURE_CATALOG_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp = FURNITURE_CATALOG_PATH.with_suffix(".tmp")
    tmp.write_text(json.dumps(catalog, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    tmp.replace(FURNITURE_CATALOG_PATH)
    return {"ok": True, "items": changed}


def write_furniture_meta(data: dict) -> dict | None:
    """Слить models с диском: native* от bake не затираем клиентским lastPose-only PUT."""
    if not isinstance(data, dict):
        return None
    incoming = data.get("models", {})
    if not isinstance(incoming, dict):
        return None
    if len(json.dumps(incoming)) > 1_500_000:
        return None
    existing = read_furniture_meta()
    merged = dict(existing.get("models") or {})
    for mid, entry in incoming.items():
        if not isinstance(mid, str) or not mid or not isinstance(entry, dict):
            continue
        prev = merged.get(mid) if isinstance(merged.get(mid), dict) else {}
        next_entry = dict(prev)
        # габариты — только если клиент/bake прислал nativeM
        for key in ("file", "catalogCm", "fit", "nativeM", "nativeMin", "nativeMax", "nativeCenter"):
            if key in entry and entry[key] is not None:
                next_entry[key] = entry[key]
        pose = entry.get("lastPose")
        if isinstance(pose, dict):
            next_entry["lastPose"] = {
                "sx": max(0.05, abs(float(pose.get("sx") or 1))),
                "sy": max(0.05, abs(float(pose.get("sy") or 1))),
                "sz": max(0.05, abs(float(pose.get("sz") or 1))),
                "mirror": bool(pose.get("mirror")),
                "mirrorZ": bool(pose.get("mirrorZ")),
            }
        merged[mid] = next_entry
    payload = {
        "v": int(data.get("v") or existing.get("v") or 1),
        "updated": data.get("updated") or existing.get("updated"),
        "models": merged,
    }
    FURNITURE_META_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp = FURNITURE_META_PATH.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(FURNITURE_META_PATH)
    return payload


class Handler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):
        pass

    def is_author(self) -> bool:
        cookie = SimpleCookie()
        cookie.load(self.headers.get("Cookie", ""))
        morsel = cookie.get(COOKIE_NAME)
        return bool(morsel and token_ok(morsel.value))

    def send_json(self, code: int, payload: dict):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def read_json(self) -> dict:
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0 or length > 1_000_000:
            return {}
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            return {}
        return data if isinstance(data, dict) else {}

    def set_author_cookie(self, token: str | None):
        if token:
            cookie = (
                f"{COOKIE_NAME}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={TOKEN_TTL_SEC}"
            )
        else:
            cookie = f"{COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0"
        self.send_header("Set-Cookie", cookie)

    def password_from_request(self, data: dict) -> str:
        password = data.get("password")
        if isinstance(password, str) and password:
            return password
        header = self.headers.get("Authorization", "")
        scheme, _, token = header.partition(" ")
        if scheme.lower() != "basic" or not token.strip():
            return ""
        try:
            decoded = base64.b64decode(token.strip(), validate=True).decode("utf-8")
        except (ValueError, UnicodeDecodeError):
            return ""
        _user, sep, password = decoded.partition(":")
        return password if sep else ""

    def do_OPTIONS(self):
        path = urlparse(self.path).path
        if path.startswith("/api/"):
            self.send_response(HTTPStatus.NO_CONTENT)
            self.send_header("Allow", "GET, PUT, POST, DELETE, OPTIONS, HEAD")
            self.end_headers()
            return
        self.send_error(HTTPStatus.NOT_FOUND)

    def do_HEAD(self):
        self.handle_request(body=False)

    def do_GET(self):
        self.handle_request(body=True)

    def do_POST(self):
        path = urlparse(self.path).path
        if path == "/api/auth":
            data = self.read_json()
            password = self.password_from_request(data)
            if password and hmac.compare_digest(password.encode("utf-8"), PASSWORD.encode("utf-8")):
                token = make_token()
                body = json.dumps({"author": True}, ensure_ascii=False).encode("utf-8")
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.set_author_cookie(token)
                self.end_headers()
                self.wfile.write(body)
                return
            self.send_json(HTTPStatus.UNAUTHORIZED, {"author": False, "error": "bad_password"})
            return
        # Агентский дамп света (без auth) — только локальная отладка.
        if path == "/api/debug-dump":
            data = self.read_json()
            if not isinstance(data, dict):
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": "bad_json"})
                return
            out = ROOT / "data" / "debug-light-dump.json"
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
            self.send_json(HTTPStatus.OK, {"ok": True, "path": str(out)})
            return
        self.send_error(HTTPStatus.NOT_FOUND)

    def do_DELETE(self):
        path = urlparse(self.path).path
        if path == "/api/auth":
            body = json.dumps({"author": False}, ensure_ascii=False).encode("utf-8")
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.set_author_cookie(None)
            self.end_headers()
            self.wfile.write(body)
            return
        self.send_error(HTTPStatus.NOT_FOUND)

    def do_PUT(self):
        path = urlparse(self.path).path
        if path == "/api/likes":
            if not self.is_author():
                self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "author_required"})
                return
            data = self.read_json()
            likes = data.get("likes", data)
            if not isinstance(likes, dict):
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": "bad_likes"})
                return
            write_likes(likes)
            self.send_json(HTTPStatus.OK, {"likes": read_likes()})
            return
        if path.startswith("/api/thumb/"):
            if not self.is_author():
                self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "author_required"})
                return
            thumb_id = unquote(path[len("/api/thumb/") :]).strip()
            if not SAFE_THUMB.match(thumb_id):
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": "bad_id"})
                return
            length = int(self.headers.get("Content-Length", "0") or "0")
            if length <= 0 or length > 8_000_000:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": "bad_body"})
                return
            raw = self.rfile.read(length)
            ctype = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
            if ctype == "application/json":
                try:
                    data = json.loads(raw.decode("utf-8"))
                except (UnicodeDecodeError, json.JSONDecodeError):
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "bad_json"})
                    return
                b64 = data.get("jpeg") if isinstance(data, dict) else None
                if not isinstance(b64, str) or not b64:
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "bad_jpeg"})
                    return
                if "," in b64:
                    b64 = b64.split(",", 1)[1]
                try:
                    raw = base64.b64decode(b64, validate=True)
                except (ValueError, TypeError):
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "bad_b64"})
                    return
            THUMBS_DIR.mkdir(parents=True, exist_ok=True)
            out = THUMBS_DIR / f"{thumb_id}.jpg"
            tmp = out.with_suffix(".tmp")
            tmp.write_bytes(raw)
            tmp.replace(out)
            self.send_json(HTTPStatus.OK, {"ok": True, "path": f"style-thumbs/{thumb_id}.jpg"})
            return
        if path == "/api/furniture-meta":
            data = self.read_json()
            saved = write_furniture_meta(data)
            if saved is None:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": "bad_meta"})
                return
            self.send_json(HTTPStatus.OK, saved)
            return
        if path == "/api/furniture-catalog":
            if not self.is_author():
                self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "author_required"})
                return
            data = self.read_json()
            saved = patch_catalog_block_walk(data)
            if saved is None:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": "bad_catalog"})
                return
            self.send_json(HTTPStatus.OK, saved)
            return
        if path.startswith("/api/furniture/"):
            variant = unquote(path[len("/api/furniture/") :]).strip()
            if not SAFE_VARIANT.match(variant):
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": "bad_variant"})
                return
            data = self.read_json()
            saved = write_furniture(variant, data)
            if saved is None:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": "bad_furniture"})
                return
            self.send_json(HTTPStatus.OK, saved)
            return
        self.send_error(HTTPStatus.NOT_FOUND)

    def handle_request(self, body: bool):
        parsed = urlparse(self.path)
        path = unquote(parsed.path)
        if path == "/api/auth":
            self.send_json(HTTPStatus.OK, {"author": self.is_author()})
            return
        if path == "/api/likes":
            self.send_json(HTTPStatus.OK, {"likes": read_likes()})
            return
        if path == "/api/furniture-meta":
            self.send_json(HTTPStatus.OK, read_furniture_meta())
            return
        if path.startswith("/api/furniture/"):
            variant = unquote(path[len("/api/furniture/") :]).strip()
            if not SAFE_VARIANT.match(variant):
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": "bad_variant"})
                return
            self.send_json(HTTPStatus.OK, read_furniture(variant))
            return
        if path == "/api/tv":
            self.send_json(HTTPStatus.OK, {"files": list_tv_files()})
            return
        if path == "/api/monitors":
            self.send_json(HTTPStatus.OK, {"files": list_monitors_files()})
            return
        if path.startswith("/api/"):
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        # Обычная раздача файлов без Basic Auth — страница всегда открывается.
        if not body:
            super().do_HEAD()
        else:
            super().do_GET()


class ViewerServer(ThreadingHTTPServer):
    # Браузер тянет десятки модулей + furn-pack (~40 МБ) сразу.
    # Дефолт listen backlog=5 → SYN drop / ERR_CONNECTION_RESET через Caddy/SSH.
    request_queue_size = 128
    allow_reuse_address = True


def main():
    # Соль для cookie чуть разная на каждый старт процесса не нужна — привязана к паролю.
    _ = secrets.token_hex(8)
    server = ViewerServer((HOST, PORT), Handler)
    server.serve_forever()


if __name__ == "__main__":
    main()
