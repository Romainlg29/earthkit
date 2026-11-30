import { llmsIndex } from '@/lib/source'

export const revalidate = false

export const GET = () => new Response(llmsIndex())
