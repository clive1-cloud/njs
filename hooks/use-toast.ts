'use client'

import * as React from 'react'
import { toast as sonner } from 'sonner'

type ToastInput = {
  title?: React.ReactNode
  description?: React.ReactNode
  variant?: 'default' | 'destructive'
  action?: React.ReactNode
}

export function toast({ title, description, variant, action }: ToastInput) {
  const message = title ?? description
  const options = { description: title ? description : undefined, action }
  return variant === 'destructive'
    ? sonner.error(message, options)
    : sonner.success(message, options)
}

export function useToast() {
  return { toast }
}
