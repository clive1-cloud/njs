'use server'

import { Cart, OrderItem, ShippingAddress, IOrderList } from "@/types"
import { formatError, round2 } from '../utils'
import { AVAILABLE_DELIVERY_DATES, PAGE_SIZE} from "../constant"
import { connectToDatabase } from "../db"
import { auth } from '@/auth'
import { OrderInputSchema } from '../validator'
import Order, { IOrder } from '../db/models/order.models'
import { paypal } from '../paypal'
import { sendPurchaseReceipt } from '@/emails'
import { revalidatePath } from 'next/cache'
import User from '../db/models/user.model'
import { DateRange } from 'react-day-picker'
import Product from '../db/models/product.models'
import { isValidObjectId } from 'mongoose'
import { markOrderPaid } from '../order-payment'

// Loads an order only for the customer who placed it, or for an admin
async function findAllowedOrder(orderId: string) {
  const session = await auth()
  if (!session?.user?.id || !isValidObjectId(orderId)) return null
  await connectToDatabase()
  const order = await Order.findById(orderId)
  if (!order) return null
  const isOwner = String(order.user) === session.user.id
  if (!isOwner && session.user.role !== 'Admin') return null
  return order
}

// GET ORDERS
export async function getOrderSummary(date: DateRange) {
  const session = await auth()
  if (session?.user?.role !== 'Admin') {
    throw new Error('Admin permission required')
  }
  await connectToDatabase()

  const ordersCount = await Order.countDocuments({
    createdAt: {
      $gte: date.from,
      $lte: date.to,
    },
  })
  const productsCount = await Product.countDocuments({
    createdAt: {
      $gte: date.from,
      $lte: date.to,
    },
  })
  const usersCount = await User.countDocuments({
    createdAt: {
      $gte: date.from,
      $lte: date.to,
    },
  })

  const totalSalesResult = await Order.aggregate([
    {
      $match: {
        createdAt: {
          $gte: date.from,
          $lte: date.to,
        },
      },
    },
    {
      $group: {
        _id: null,
        sales: { $sum: '$totalPrice' },
      },
    },
    { $project: { totalSales: { $ifNull: ['$sales', 0] } } },
  ])
  const totalSales = totalSalesResult[0] ? totalSalesResult[0].totalSales : 0

  const today = new Date()
  const sixMonthEarlierDate = new Date(
    today.getFullYear(),
    today.getMonth() - 5,
    1
  )
  const monthlySales = await Order.aggregate([
    {
      $match: {
        createdAt: {
          $gte: sixMonthEarlierDate,
        },
      },
    },
    {
      $group: {
        _id: { $dateToString: { format: '%Y-%m', date: '$createdAt' } },
        totalSales: { $sum: '$totalPrice' },
      },
    },
    {
      $project: {
        _id: 0,
        label: '$_id',
        value: '$totalSales',
      },
    },

    { $sort: { label: -1 } },
  ])
  const topSalesCategories = await getTopSalesCategories(date)
  const topSalesProducts = await getTopSalesProducts(date)

  const latestOrders = await Order.find()
    .populate('user', 'name')
    .sort({ createdAt: 'desc' })
    .limit(PAGE_SIZE)
  return {
    ordersCount,
    productsCount,
    usersCount,
    totalSales,
    monthlySales: JSON.parse(JSON.stringify(monthlySales)),
    salesChartData: JSON.parse(JSON.stringify(await getSalesChartData(date))),
    topSalesCategories: JSON.parse(JSON.stringify(topSalesCategories)),
    topSalesProducts: JSON.parse(JSON.stringify(topSalesProducts)),
    latestOrders: JSON.parse(JSON.stringify(latestOrders)) as IOrderList[],
  }
}

async function getSalesChartData(date: DateRange) {
  const result = await Order.aggregate([
    {
      $match: {
        createdAt: {
          $gte: date.from,
          $lte: date.to,
        },
      },
    },
    {
      $group: {
        _id: {
          year: { $year: '$createdAt' },
          month: { $month: '$createdAt' },
          day: { $dayOfMonth: '$createdAt' },
        },
        totalSales: { $sum: '$totalPrice' },
      },
    },
    {
      $project: {
        _id: 0,
        date: {
          $concat: [
            { $toString: '$_id.year' },
            '/',
            { $toString: '$_id.month' },
            '/',
            { $toString: '$_id.day' },
          ],
        },
        totalSales: 1,
      },
    },
    { $sort: { date: 1 } },
  ])

  return result
}

async function getTopSalesProducts(date: DateRange) {
  const result = await Order.aggregate([
    {
      $match: {
        createdAt: {
          $gte: date.from,
          $lte: date.to,
        },
      },
    },
    // Step 1: Unwind orderItems array
    { $unwind: '$items' },

    // Step 2: Group by productId to calculate total sales per product
    {
      $group: {
        _id: {
          name: '$items.name',
          image: '$items.image',
          _id: '$items.product',
        },
        totalSales: {
          $sum: { $multiply: ['$items.quantity', '$items.price'] },
        }, // Assume quantity field in orderItems represents units sold
      },
    },
    {
      $sort: {
        totalSales: -1,
      },
    },
    { $limit: 6 },

    // Step 3: Replace productInfo array with product name and format the output
    {
      $project: {
        _id: 0,
        id: '$_id._id',
        label: '$_id.name',
        image: '$_id.image',
        value: '$totalSales',
      },
    },

    // Step 4: Sort by totalSales in descending order
    { $sort: { _id: 1 } },
  ])

  return result
}

async function getTopSalesCategories(date: DateRange, limit = 5) {
  const result = await Order.aggregate([
    {
      $match: {
        createdAt: {
          $gte: date.from,
          $lte: date.to,
        },
      },
    },
    // Step 1: Unwind orderItems array
    { $unwind: '$items' },
    // Step 2: Group by productId to calculate total sales per product
    {
      $group: {
        _id: '$items.category',
        totalSales: { $sum: '$items.quantity' }, // Assume quantity field in orderItems represents units sold
      },
    },
    // Step 3: Sort by totalSales in descending order
    { $sort: { totalSales: -1 } },
    // Step 4: Limit to top N products
    { $limit: limit },
  ])

  return result
}


// CREATE ORDER
export const createOrder = async (clientSideCart: Cart) => {
  try {
    await connectToDatabase()
    const session = await auth()
    if (!session) throw new Error('User not authenticated')
    if (!session.user?.email) throw new Error('No user email in session')

    let userId = session.user.id

    if (!userId) {
      const dbUser = await User.findOne({ email: session.user.email }).select(
        '_id'
      )
      if (!dbUser) throw new Error('User not found in database')
      userId = dbUser._id.toString()
    }

    const createdOrder = await createOrderFromCart(clientSideCart, userId)

    return {
      success: true,
      message: 'Order placed successfully',
      data: { orderId: createdOrder._id.toString() },
    }
  } catch (error) {
    console.error('CREATE ORDER ERROR:', error)
    return { success: false, message: formatError(error) }
  }
}

// Not exported: every exported function in this file can be called from a browser
const createOrderFromCart = async (clientSideCart: Cart, userId: string) => {
  if (
    clientSideCart.deliveryDateIndex !== undefined &&
    !AVAILABLE_DELIVERY_DATES[clientSideCart.deliveryDateIndex]
  ) {
    throw new Error('Please choose a valid delivery date')
  }

  // Never trust prices from the browser: read them from the database
  const products = await Product.find({
    _id: { $in: clientSideCart.items.map((item) => item.product) },
    isPublished: true,
  })

  const items = clientSideCart.items.map((item) => {
    const product = products.find((p) => String(p._id) === item.product)
    if (!product) throw new Error(`${item.name} is no longer available`)
    // The same product can be in the cart in several sizes or colors
    const wanted = clientSideCart.items
      .filter((x) => x.product === item.product)
      .reduce((sum, x) => sum + x.quantity, 0)
    if (item.quantity < 1 || wanted > product.countInStock) {
      throw new Error(`Not enough stock for ${product.name}`)
    }
    return {
      ...item,
      name: product.name,
      price: product.price,
      countInStock: product.countInStock,
    }
  })

  const calculatedCart = await calcDeliveryDateAndPrice({
    items,
    ShippingAddress: clientSideCart.ShippingAddress,
    deliveryDateIndex: clientSideCart.deliveryDateIndex,
  })

  const cart = {
    ...clientSideCart,
    ...calculatedCart,
    items,
  }

  const order = OrderInputSchema.parse({
    user: userId,
    items: cart.items,
    shippingAddress: cart.ShippingAddress,
    paymentMethod: cart.paymentMethod,
    itemsPrice: cart.itemsPrice,
    shippingPrice: cart.shippingPrice ?? 0,
    taxPrice: cart.taxPrice,
    totalPrice: cart.totalPrice,
    expectedDeliveryDate: cart.expectedDeliveryDate,
  })

  return await Order.create(order)
}

export async function getOrderById(orderId: string): Promise<IOrder | null> {
  const order = await findAllowedOrder(orderId)
  if (!order) return null
  return JSON.parse(JSON.stringify(order))
}

export async function createPayPalOrder(orderId: string) {
  try {
    const order = await findAllowedOrder(orderId)
    if (order) {
      if (order.isPaid) throw new Error('This order is already paid')
      const paypalOrder = await paypal.createOrder(order.totalPrice)
      order.paymentResult = {
        _id: paypalOrder.id,
        email_address: '',
        status: '',
        pricePaid: '0',
      }
      await order.save()
      return {
        success: true,
        message: 'PayPal order created successfully',
        data: paypalOrder.id,
      }
    } else {
      throw new Error('Order not found')
    }
  } catch (err) {
    return { success: false, message: formatError(err) }
  }
}

export async function approvePayPalOrder(
  orderId: string,
  data: { orderID: string }
) {
  try {
    const order = await findAllowedOrder(orderId)
    if (!order) throw new Error('Order not found')
    if (order.isPaid) throw new Error('This order is already paid')

    // Check the PayPal ID before any money is taken
    if (!order.paymentResult?._id || data.orderID !== order.paymentResult._id) {
      throw new Error('PayPal order does not match this order')
    }

    const captureData = await paypal.capturePayment(data.orderID)
    if (
      !captureData ||
      captureData.id !== order.paymentResult._id ||
      captureData.status !== 'COMPLETED'
    ) {
      throw new Error(
        `Payment verification failed. Status: ${captureData?.status}`
      )
    }

    const justPaid = await markOrderPaid(orderId, {
      _id: captureData.id,
      status: captureData.status,
      email_address: captureData.payer?.email_address ?? '',
      pricePaid:
        captureData.purchase_units[0]?.payments?.captures[0]?.amount?.value ??
        '0',
    })

    if (justPaid) {
      try {
        const paidOrder = await Order.findById(orderId).populate(
          'user',
          'email'
        )
        if (paidOrder) await sendPurchaseReceipt({ order: paidOrder })
      } catch (emailErr) {
        console.error('Receipt email failed, but the payment is saved', emailErr)
      }
    }

    revalidatePath(`/account/orders/${orderId}`)

    return {
      success: true,
      message: 'Your order has been successfully paid by PayPal',
    }
  } catch (err) {
    console.error('PayPal approval error', err)
    return { success: false, message: formatError(err) }
  }
}

export const calcDeliveryDateAndPrice = async ({
  items,
  ShippingAddress,
  deliveryDateIndex,
}: {
  deliveryDateIndex?: number
  items: OrderItem[]
  ShippingAddress?: ShippingAddress
}) => {
  const itemsPrice = round2(
    items.reduce((acc, item) => acc + item.price * item.quantity, 0)
  )

  const deliveryDate =
    AVAILABLE_DELIVERY_DATES[
      deliveryDateIndex === undefined
        ? AVAILABLE_DELIVERY_DATES.length - 1
        : deliveryDateIndex
    ]

  const shippingPrice =
    !ShippingAddress || !deliveryDate
      ? undefined
      : deliveryDate.freeShippingMinPrices > 0 &&
        itemsPrice >= deliveryDate.freeShippingMinPrices
      ? 0
      : deliveryDate.shippingPrice

  const taxPrice = !ShippingAddress ? 0 : round2(itemsPrice * 0.15)

  const totalPrice = round2(
    itemsPrice +
      (shippingPrice ? round2(shippingPrice) : 0) +
      (taxPrice ? round2(taxPrice) : 0)
  )

  return {
    AVAILABLE_DELIVERY_DATES,
    deliveryDateIndex:
      deliveryDateIndex === undefined
        ? AVAILABLE_DELIVERY_DATES.length - 1
        : deliveryDateIndex,
    itemsPrice,
    shippingPrice,
    ShippingPrice: shippingPrice, // name used by the cart
    taxPrice,
    totalPrice,
    expectedDeliveryDate: new Date(
      Date.now() + (deliveryDate?.daysToDeliver || 0) * 24 * 60 * 60 * 1000
    ),
  }
}

export async function getMyOrders({
  limit,
  page,
}: {
  limit?: number
  page: number
}) {
  limit = limit || PAGE_SIZE
  await connectToDatabase()
  const session = await auth()
  if (!session) {
    throw new Error('User is not authenticated')
  }
  const skipAmount = (Number(page) - 1) * limit
  const orders = await Order.find({
    user: session?.user?.id,
  })
    .sort({ createdAt: 'desc' })
    .skip(skipAmount)
    .limit(limit)
  const ordersCount = await Order.countDocuments({ user: session?.user?.id })

  return {
    data: JSON.parse(JSON.stringify(orders)),
    totalPages: Math.ceil(ordersCount / limit),
  }
}