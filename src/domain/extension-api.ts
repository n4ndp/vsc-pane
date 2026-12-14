// The API drives end-to-end tests; installed from the Marketplace, other extensions get nothing from it.
export function exposedApi<Api>(api: Api, { production }: { readonly production: boolean }): Api | undefined {
  return production ? undefined : api;
}
