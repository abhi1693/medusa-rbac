import assert from "node:assert/strict"

export async function verifyLayouts(base, { fixture, apiKey }) {
  const tokens = {}
  for (const [name, actor] of Object.entries(fixture)) {
    const response = await fetch(`${base}/auth/user/emailpass`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: actor.email, password: actor.password }),
    })
    assert.equal(response.status, 200, `native authentication: ${name}`)
    tokens[name] = (await response.json()).token
    assert.equal(typeof tokens[name], "string")
  }
  const request = async (name, path, method = "GET", body, expected = 200) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        ...(name ? { authorization: `Bearer ${tokens[name]}` } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
    const text = await response.text()
    const result = response.headers
      .get("content-type")
      ?.includes("application/json")
      ? JSON.parse(text)
      : { message: text }
    assert.equal(
      response.status,
      expected,
      `${name || "unauthenticated"} ${method} ${path}: ${JSON.stringify(result)}`
    )
    return result
  }
  const actors = "/admin/access/actors/api-key"
  const found = await request("superuser", actors + "?id=" + apiKey.id)
  assert.deepEqual(found.actors, [
    { id: apiKey.id, label: "Catalog integration", description: apiKey.id },
  ])
  const assign = (version, role_ids, active = true) =>
    request("superuser", actors + "/" + apiKey.id, "POST", {
      version,
      role_ids,
      active,
    })
  async function useKey(path, expected, body) {
    const response = await fetch(base + path, {
      method: body ? "POST" : "GET",
      headers: {
        authorization:
          "Basic " + Buffer.from(apiKey.token + ":").toString("base64"),
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    })
    assert.equal(response.status, expected, path + " " + response.status)
    if (expected === 200)
      assert.equal(response.headers.get("cache-control"), "no-store")
  }
  const tags = "/admin/product-tags"
  await useKey(tags, 403)
  await assign(0, [apiKey.reader])
  await useKey(tags, 200)
  await useKey("/admin/orders", 403)
  await useKey(tags, 403, { value: "blocked" })
  await useKey("/admin/access/me", 403)
  await useKey("/admin/api-keys", 403)
  await assign(1, [apiKey.writer])
  await useKey(tags, 403)
  await useKey(tags, 200, { value: "authorized" })
  await useKey("/admin/orders", 200)
  await useKey("/admin/orders/other", 403)
  await assign(2, [apiKey.writer], false)
  await useKey("/admin/orders", 403)
  await assign(3, [apiKey.reader])
  await useKey(tags, 200)
  await request(
    "superuser",
    "/admin/api-keys/" + apiKey.id + "/revoke",
    "POST",
    {}
  )
  await useKey(tags, 401)
  console.info(
    "PASS: API key role changes, writes, deactivation and revocation"
  )
  const zone = "/admin/layouts/product.details/configuration"
  const configuration = (order) => ({
    widgets: { "core:product-general": { section: "main", order } },
  })
  await request(null, zone, "GET", undefined, 401)
  await request(
    "first",
    zone,
    "POST",
    {
      configuration: configuration(1),
      user_id: fixture.second.id,
    },
    400
  )
  await request(
    "second",
    zone,
    "POST",
    {
      is_default: false,
      configuration: configuration(2),
      user_id: fixture.first.id,
    },
    400
  )
  await request("first", zone, "POST", { configuration: configuration(1) })
  await request("second", zone, "POST", {
    is_default: false,
    configuration: configuration(2),
  })
  const first = await request("first", `${zone}?user_id=${fixture.second.id}`)
  const second = await request("second", zone)
  assert.equal(first.personal_configuration.user_id, fixture.first.id)
  assert.deepEqual(first.personal_configuration.configuration, configuration(1))
  assert.equal(second.personal_configuration.user_id, fixture.second.id)
  assert.deepEqual(
    second.personal_configuration.configuration,
    configuration(2)
  )
  await request(
    "first",
    zone,
    "POST",
    { is_default: true, configuration: configuration(3) },
    403
  )
  for (const is_default of ["false", "true", 0, 1, null, [], {}])
    for (const actor of ["first", "manager", "superuser"])
      await request(
        actor,
        zone,
        "POST",
        { is_default, configuration: configuration(3) },
        actor === "superuser" ? 400 : 403
      )
  await request("manager", zone, "POST", {
    is_default: true,
    configuration: configuration(3),
  })
  const shared = await request("first", zone)
  assert.equal(shared.default_configuration.is_system_default, true)
  assert.equal(shared.default_configuration.user_id, null)
  assert.deepEqual(shared.default_configuration.configuration, configuration(3))
  for (const query of [
    "",
    `?user_id=${fixture.first.id}`,
    `?$or[0][user_id]=${fixture.first.id}`,
    "?fields=id,user_id,is_system_default,configuration",
  ]) {
    const result = await request(
      "second",
      `/admin/layouts/configurations${query}`
    )
    assert.ok(
      result.layout_configurations.every(
        (layout) =>
          layout.user_id === fixture.second.id ||
          layout.is_system_default === true
      ),
      "native list never reveals another user's personal layout"
    )
  }
  await request(
    "first",
    `${zone}?user_id=${fixture.second.id}&is_default=true`,
    "DELETE",
    { is_default: true }
  )
  assert.equal((await request("first", zone)).personal_configuration, null)
  assert.deepEqual(
    (await request("second", zone)).personal_configuration.configuration,
    configuration(2)
  )
  assert.deepEqual(
    (await request("first", zone)).default_configuration.configuration,
    configuration(3)
  )
  const currentProfile = await request(
    "inactive",
    "/admin/users/me?fields=metadata",
    "POST",
    { first_name: "Current staff" }
  )
  assert.equal(currentProfile.user.id, fixture.inactive.id)
  assert.equal(currentProfile.user.first_name, "Current staff")
  assert.equal("metadata" in currentProfile.user, false)
  await request("first", "/admin/users/me", "POST", { metadata: {} }, 403)
  const updatedProfile = await request(
    "inactive",
    `/admin/users/${fixture.inactive.id}`,
    "POST",
    { first_name: "Pending staff" }
  )
  assert.equal(updatedProfile.user.id, fixture.inactive.id)
  assert.equal(updatedProfile.user.first_name, "Pending staff")
  for (const method of ["GET", "POST", "DELETE"])
    await request(
      "inactive",
      zone,
      method,
      method === "POST" ? { configuration: configuration(4) } : undefined,
      403
    )
  for (const [path, method] of [
    [zone, "PUT"],
    ["/admin/layouts", "GET"],
    ["/admin/layouts/configurations", "POST"],
    [`${zone}/shared`, "POST"],
  ]) {
    await request("first", path, method, undefined, 403)
    await request("superuser", path, method, undefined, 404)
  }
  for (const path of ["/admin/api-keys", "/admin/workflows-executions"]) {
    await request("superuser", path)
    await request("first", path, "GET", undefined, 403)
  }
  await request(
    "superuser",
    "/admin/unmapped-plugin-route",
    "GET",
    undefined,
    404
  )
  await request("first", "/admin/unmapped-plugin-route", "GET", undefined, 403)
  await request(
    "second",
    "/admin/layouts/configurations?fields=*user.auth_identity",
    "GET",
    undefined,
    403
  )
  console.info(
    "PASS: native HTTP layouts preserve personal ownership, shared settings permission, active staff, native Superuser validation and ordinary-role unknown-route denial"
  )
}
