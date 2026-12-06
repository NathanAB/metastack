import { createRoot } from "react-dom/client";
import type { Bed } from "@garden/shared";

const beds: Bed[] = [];
createRoot(document.getElementById("root")!).render(<p>{beds.length} beds</p>);
