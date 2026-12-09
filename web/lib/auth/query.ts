/** A page's search params as the query string they came from. */
export function queryString(
  params: Record<string, string | string[] | undefined>,
): string {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (Array.isArray(value)) for (const v of value) query.append(key, v)
    else if (value !== undefined) query.append(key, value)
  }
  return query.toString()
}
