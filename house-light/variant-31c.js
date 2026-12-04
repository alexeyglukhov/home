// Вариант 3.1c: та же оболочка, что 3.1d (стены, крыша, окна, навес, терраса, подложка).
// Без мебели, машин и внутренностей котельной — они только у 3.1d (data/furniture + embed в app).
export {
  V31D_BASE as V31C_BASE,
  v31dWalkBoxes as v31cWalkBoxes,
  v31dFenceSegments as v31cFenceSegments,
  V31D_WINDOWS as V31C_WINDOWS,
  buildVariant31d as buildVariant31c,
} from "./variant-31d.js?v=161";
