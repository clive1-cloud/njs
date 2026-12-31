import mongoose from 'mongoose'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const globalCache = global as any
const cached = (globalCache.mongoose ??= { conn: null, promise: null })
export const connectToDatabase = async (
  MONGODB_URI = process.env.MONGODB_URI,
) => {
  if (cached.conn) return cached.conn

  if (!MONGODB_URI) throw new Error('MONGODB_URI IS NOT DEFINED')

  cached.promise = cached.promise || mongoose.connect(MONGODB_URI)
  try {
    cached.conn = await cached.promise
  } catch (error) {
    // Forget the failed attempt, so the next request connects again
    cached.promise = null
    throw error
  }
  return cached.conn
}
