import { connectToDatabase } from './db'
import Order from './db/models/order.models'
import Product from './db/models/product.models'

type PaymentResult = {
  _id: string
  status: string
  email_address: string
  pricePaid: string
}

// Marks an order as paid exactly once, then updates stock and sales.
// Returns false if the order was already paid, so a repeated message from
// PayPal or Stripe can never reduce the stock twice.
export async function markOrderPaid(
  orderId: string,
  paymentResult: PaymentResult,
): Promise<boolean> {
  await connectToDatabase()
  const order = await Order.findOneAndUpdate(
    { _id: orderId, isPaid: { $ne: true } },
    { $set: { isPaid: true, paidAt: new Date(), paymentResult } },
  )
  if (!order) return false

  for (const item of order.items) {
    const updated = await Product.updateOne(
      { _id: item.product, countInStock: { $gte: item.quantity } },
      { $inc: { countInStock: -item.quantity, numSales: item.quantity } },
    )
    if (updated.matchedCount === 0) {
      // Sold more than was left: stop at zero instead of going below it
      await Product.updateOne(
        { _id: item.product },
        { $set: { countInStock: 0 }, $inc: { numSales: item.quantity } },
      )
    }
  }
  return true
}
