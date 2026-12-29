// Whether an address answers, and whether it lets a page of ours hold it: [address, frame] or a falsy value.
export async function opens(address, origin) {
  const there = await fetch(address,{signal:AbortSignal.timeout(6000)}).catch(() => null)
  there?.body?.cancel().catch(() => {})
  const parents = /frame-ancestors([^;]*)/.exec(there?.headers.get('content-security-policy') ?? '')?.[1].trim().split(/\s+/)
  return there?.ok && [address,new URL(there.url).origin === new URL(address).origin && !there.headers.get('x-frame-options') &&
    (!parents || parents.some(p => p === '*' || p === origin))]
}
