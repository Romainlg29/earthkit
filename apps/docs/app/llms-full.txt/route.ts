import { llmsFull } from '@/lib/source'

export const revalidate = false

export const GET = async () => new Response(await llmsFull())
