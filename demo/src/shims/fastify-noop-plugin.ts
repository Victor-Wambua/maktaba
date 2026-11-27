/**
 * Stand-ins for @fastify/static, @fastify/formbody and @fastify/multipart. In the demo, static files are
 * served by the web host and the router in `fastify.ts` parses form and multipart bodies itself.
 */
export default async function noopPlugin(): Promise<void> {
  /* nothing to register */
}
