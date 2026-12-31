import { NextRequest, NextResponse } from 'next/server'
import Stripe from 'stripe'

import { sendPurchaseReceipt } from '@/emails'
import { connectToDatabase } from '@/lib/db'
import Order from '@/lib/db/models/order.models'
import '@/lib/db/models/user.model'
import { markOrderPaid } from '@/lib/order-payment'

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY as string)

export async function POST(req: NextRequest) {
  let event: Stripe.Event
  try {
    event = stripe.webhooks.constructEvent(
      await req.text(),
      req.headers.get('stripe-signature') as string,
      process.env.STRIPE_WEBHOOK_SECRET as string
    )
  } catch {
    return new NextResponse('Invalid signature', { status: 400 })
  }

  if (event.type === 'charge.succeeded') {
    await connectToDatabase()
    const charge = event.data.object
    const orderId = charge.metadata.orderId
    const email = charge.billing_details.email
    const pricePaidInCents = charge.amount
    const order = await Order.findById(orderId)
    if (order == null) {
      return new NextResponse('Bad Request', { status: 400 })
    }

    if (pricePaidInCents !== Math.round(order.totalPrice * 100)) {
      console.error('Stripe amount does not match order', orderId)
      return new NextResponse('Amount mismatch', { status: 400 })
    }

    const justPaid = await markOrderPaid(orderId, {
      _id: event.id,
      status: 'COMPLETED',
      email_address: email ?? '',
      pricePaid: (pricePaidInCents / 100).toFixed(2),
    })
    if (justPaid) {
      try {
        const paidOrder = await Order.findById(orderId).populate(
          'user',
          'email'
        )
        if (paidOrder) await sendPurchaseReceipt({ order: paidOrder })
      } catch (err) {
        console.error('Receipt email failed, but the payment is saved', err)
      }
    }
    return NextResponse.json({
      message: 'updateOrderToPaid was successful',
    })
  }
  return new NextResponse()
}