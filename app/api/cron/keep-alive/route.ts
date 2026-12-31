import { NextResponse } from 'next/server'
import { connectToDatabase } from '@/lib/db'
import Product from '@/lib/db/models/product.models'

// Vercel calls this once a day (see vercel.json). Reading one record keeps the
// free MongoDB cluster active, because Atlas pauses it when it is not used.
export const dynamic = 'force-dynamic'

export const GET = async () => {
  try {
    await connectToDatabase()
    await Product.findOne().select('_id').lean()
    return NextResponse.json({ ok: true })
  } catch (error) {
    console.error('Database check failed', error)
    return NextResponse.json({ ok: false }, { status: 503 })
  }
}
