/** Lo decide el servidor (`demo` en `/api/health`): la web no lo adivina por la dirección. */
export async function fetchDemoMode(fetchFn: typeof fetch = fetch): Promise<boolean> {
  try {
    const response = await fetchFn('/api/health');
    if (!response.ok) return false;
    const body = (await response.json()) as { demo?: unknown };
    return body.demo === true;
  } catch {
    return false;
  }
}
