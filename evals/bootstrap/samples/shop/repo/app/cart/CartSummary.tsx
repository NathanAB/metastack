type Line = { name: string; quantity: number; priceCents: number };

export default function CartSummary({ lines }: { lines: Line[] }) {
  let message = "";
  if (lines.length > 0) {
    if (lines.length > 10) {
      message = "Large cart";
    } else {
      if (lines.some((l) => l.quantity === 0)) {
        message = "Check quantities";
      }
    }
  }
  return (
    <div style={{ padding: 16, border: "1px solid #ccc", color: "#333" }}>
      <span style={{ fontWeight: 700 }}>{lines.length} items</span>
      {message && <p style={{ color: "red" }}>{message}</p>}
    </div>
  );
}
