import type { IApiKeyModuleService } from "@medusajs/framework/types"
import { MedusaError, Modules } from "@medusajs/framework/utils"
import type { MedusaRequest } from "@medusajs/framework/http"

export type ActorOption = {
  id: string
  label: string
  description?: string
}

export type ActorListQuery = {
  q?: string
  id?: string
  offset: number
  limit: number
}

export type ActorListResult = {
  actors: ActorOption[]
  count: number
}

export type ActorProvider = {
  type: string
  validate: (id: string, request: MedusaRequest) => Promise<void>
  /** Search only this provider's actors, including exact-id selection hydration. */
  list?: (
    query: ActorListQuery,
    request: MedusaRequest
  ) => Promise<ActorListResult>
}

export const secretKeyProvider: ActorProvider = {
  type: "api-key",
  async validate(id, request) {
    const key = await request.scope
      .resolve<IApiKeyModuleService>(Modules.API_KEY)
      .retrieveApiKey(id, { select: ["id", "type"] })
    if (key.type !== "secret")
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Expected a secret API key"
      )
  },
  async list({ q, id, offset, limit }, request) {
    const [keys, count] = await request.scope
      .resolve<IApiKeyModuleService>(Modules.API_KEY)
      .listAndCountApiKeys(
        { type: "secret", ...(q ? { q } : {}), ...(id ? { id } : {}) },
        {
          select: ["id", "title"],
          skip: offset,
          take: limit,
          order: { id: "ASC" },
        }
      )
    return {
      actors: keys.map(({ id, title }) => ({
        id,
        label: title.trim() || id,
        description: id,
      })),
      count,
    }
  },
}
