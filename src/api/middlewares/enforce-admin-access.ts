import type {
  AuthenticatedMedusaRequest,
  MedusaRequest,
  MedusaNextFunction,
  MedusaResponse,
} from "@medusajs/framework/http"
import type { IUserModuleService } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import { ACCESS_CONTROL } from "../../modules/access-control"
import type AccessControlService from "../../modules/access-control/service"
import { canonicalPath } from "../../lib/access/route-facts"
import { describeNative } from "../../lib/access/native-resources"
import { operationAllowed } from "../../lib/access/resources"
import { isSuperuser } from "../../lib/access/permissions"
import {
  nativeFieldSelection,
  nativePromotionRuleValue,
  validateFieldSelection,
  validateSortSelection,
} from "../../lib/access/policy"

export async function enforceAdminAccess(
  request: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const req = request as AuthenticatedMedusaRequest
  try {
    if (!canonicalPath(req.originalUrl))
      return res
        .status(403)
        .json({ message: "Ambiguous Admin path is not allowed" })
    if (
      describeNative(req.method, req.originalUrl, req.body)?.access === "public"
    )
      return next()
    const auth = req.auth_context
    const key = auth?.actor_type === "api-key"
    if (!auth?.actor_id || (!key && auth.actor_type !== "user"))
      return res
        .status(401)
        .json({ message: "An authenticated Admin identity is required" })
    res.setHeader("Cache-Control", "no-store")
    const access = req.scope.resolve<AccessControlService>(ACCESS_CONTROL)
    if (key && !access.configuration.apiKeys)
      return res.status(401).json({ message: "API key access is disabled" })
    // Native Admin authentication already checked the secret and its revocation.
    // Keep the actor namespace intact even if IDs overlap with a staff account.
    if (!key)
      await req.scope
        .resolve<IUserModuleService>(Modules.USER)
        .retrieveUser(auth.actor_id, { select: ["id"] })
    const principal = key
      ? await access.actorPrincipal({ type: "api-key", id: auth.actor_id })
      : await access.principal(auth.actor_id)
    const native = describeNative(
      req.method,
      req.originalUrl,
      req.body,
      auth.actor_id
    )

    // The native account lookup and current persisted assignment above establish
    // Superuser authority. Keep guarded account-deletion redirects below, while
    // native routes and validators own all other Superuser operations.
    if (isSuperuser(principal) && !native?.action.redirect) {
      const ruleValue = nativePromotionRuleValue(
        native?.resource || "",
        native?.params || {},
        req.query
      )
      if (ruleValue !== undefined) {
        req.query.value = ruleValue
        delete req.query.id
      }
      return next()
    }

    const descriptor = await access.resolveRequest(req)
    const context = await access.permissionContext(req)
    const allowed = (permission: string) =>
      access.allows(principal, permission, context)
    if (!descriptor || !operationAllowed(principal, descriptor, allowed))
      return res
        .status(403)
        .json({ message: "You do not have permission for this operation" })
    if (descriptor.action.forceFields)
      req.query.fields = descriptor.action.forceFields.join(",")
    const fallback = descriptor.action.fallbackFields
    const restricted =
      fallback && (!principal.active || !fallback.permissions.every(allowed))
    if (restricted) req.query.fields = fallback.fields.join(",")
    if (["GET", "HEAD"].includes(req.method)) {
      const ruleValue = nativePromotionRuleValue(
        descriptor.resource,
        descriptor.params,
        req.query
      )
      if (ruleValue !== undefined) {
        req.query.value = ruleValue
        delete req.query.id
      }
      const fields = nativeFieldSelection(
        descriptor.fieldResource,
        req.query.fields
      )
      if (fields !== req.query.fields) req.query.fields = fields
      if (
        !validateFieldSelection(
          descriptor.fieldResource,
          req.query.fields,
          descriptor.fields
        )
      )
        return res
          .status(403)
          .json({ message: "This field selection is not allowed" })
      if (
        !validateSortSelection(
          descriptor.fieldResource,
          req.query.order,
          restricted
            ? fallback.fields
            : (descriptor.action.forceFields ?? descriptor.fields)
        )
      )
        return res
          .status(403)
          .json({ message: "Sorting by this field is not allowed" })
    }
    if (
      [req.query.fields, req.query.order].some(
        (selection) =>
          typeof selection === "string" &&
          descriptor.fieldRequirements.some(
            (requirement) =>
              requirement.pattern.test(selection) &&
              !requirement.permissions.every(allowed)
          )
      )
    )
      return res.status(403).json({
        message: "Additional permissions are required for these fields",
      })
    if (descriptor.action.redirect) {
      const { destination, parameter } = descriptor.action.redirect
      return res.redirect(
        307,
        destination.replace(
          `:${parameter}`,
          encodeURIComponent(descriptor.params[parameter])
        )
      )
    }
    return next()
  } catch (error) {
    return next(error)
  }
}
