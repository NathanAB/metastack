import Typography from "@mui/material/Typography";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

export default async function OrdersPage() {
  const orders = await prisma.order.findMany();
  return <Typography variant="h2">{orders.length} orders</Typography>;
}
