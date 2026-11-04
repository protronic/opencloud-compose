import type { ImapiApi } from './api'

/** Filled by index.ts when the extension is registered in OpenCloud. */
export const imapi: { api?: ImapiApi } = {}

export const useImapiApi = (): ImapiApi => {
  if (!imapi.api) throw new Error('IMApi extension is not initialised')
  return imapi.api
}
