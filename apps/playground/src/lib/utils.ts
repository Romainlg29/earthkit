import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

/** Joins class names, letting a later Tailwind class override an earlier one (shadcn's `cn`). */
export const cn = (...inputs: ClassValue[]): string => {
  return twMerge(clsx(inputs))
}
