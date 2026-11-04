import type { HttpClient } from '@opencloud-eu/web-pkg'

export interface Preset {
  name: string
  width: number
  height: number
  format: string
  background: string
  applyText: boolean
  languages: string[]
  selected: boolean
}

export interface ClientConfig {
  languages: string[]
  presets: Preset[]
  defaultOutputFolder: string
}

export interface FileRef {
  spaceId: string
  path: string
}

export interface ConvertRequest {
  files: FileRef[]
  presets?: string[]
  languages?: string[]
  applyText: boolean
  texts?: Record<string, string>
  outputFolder?: string
}

export interface ConvertedOutput {
  preset: string
  language: string
  path: string
  withText: boolean
}

export interface ConversionResult {
  spaceId: string
  path: string
  artikelnummer: string | null
  outputs: ConvertedOutput[]
  error: string | null
}

export interface ArticleTexts {
  artikelnummer: string
  texts: Record<string, string>
  updatedAt: string | null
  updatedBy: string | null
}

export interface ImageDescription {
  fileName: string
  name: string
  artikelnummer: string | null
  language: string | null
  texts: Record<string, string>
}

/**
 * Client for the IMApi backend. Requests go through the OpenCloud proxy (route /imapi/)
 * with the access token of the logged in user; IMApi reads and writes the images in
 * OpenCloud with that same token.
 */
export class ImapiApi {
  constructor(
    private readonly http: HttpClient,
    private readonly baseUrl: string
  ) {}

  private url(path: string) {
    return `${this.baseUrl.replace(/\/+$/, '')}/api/${path}`
  }

  async getConfig(): Promise<ClientConfig> {
    return (await this.http.get<ClientConfig>(this.url('config'))).data
  }

  async convert(request: ConvertRequest): Promise<ConversionResult[]> {
    // Large originals take a while; the default request timeout would be too short.
    return (await this.http.post<ConversionResult[]>(this.url('convert'), request, { timeout: 0 })).data
  }

  async describe(names: string[]): Promise<ImageDescription[]> {
    const params = new URLSearchParams()
    names.forEach((name) => params.append('name', name))
    return (await this.http.get<ImageDescription[]>(`${this.url('describe')}?${params}`)).data
  }

  async listTexts(query = '', skip = 0, take = 100): Promise<ArticleTexts[]> {
    const params = new URLSearchParams({ q: query, skip: String(skip), take: String(take) })
    return (await this.http.get<ArticleTexts[]>(`${this.url('texts')}?${params}`)).data
  }

  async getTexts(artikelnummer: string): Promise<ArticleTexts> {
    return (await this.http.get<ArticleTexts>(this.url(`texts/${encodeURIComponent(artikelnummer)}`))).data
  }

  /** Empty texts remove that language. */
  async saveTexts(artikelnummer: string, texts: Record<string, string>): Promise<ArticleTexts> {
    return (
      await this.http.put<ArticleTexts>(this.url(`texts/${encodeURIComponent(artikelnummer)}`), { texts })
    ).data
  }

  async deleteTexts(artikelnummer: string): Promise<void> {
    await this.http.delete(this.url(`texts/${encodeURIComponent(artikelnummer)}`))
  }
}

/** Readable message of a failed request (ProblemDetails title of IMApi, if any). */
export const errorMessage = (error: unknown): string => {
  const e = error as { response?: { status?: number; data?: { title?: string } }; message?: string }
  if (e?.response?.data?.title) return e.response.data.title
  if (e?.response?.status === 502 || e?.response?.status === 503 || e?.response?.status === 504)
    return 'IMApi ist nicht erreichbar'
  return e?.message ?? String(error)
}

export const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'tif', 'tiff', 'webp']
