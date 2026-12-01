import { expect, test } from "@playwright/test";

test("Configuración: cambiar la contraseña con requisitos a la vista", async ({
  page,
}) => {
  await page.request.post("/api/auth/register", {
    data: { username: "ajustes", password: "frase de prueba larga" },
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Configuración" }).click();
  await expect(page.getByRole("heading", { name: "Tu cuenta" })).toBeVisible();
  await expect(page.getByText("Usuario y contraseña")).toBeVisible();

  const save = page.getByRole("button", { name: "Guardar contraseña" });
  await page.locator("#current-password").fill("frase de prueba larga");
  const fresh = page.locator("#new-password");
  await fresh.fill("corta");
  const rules = page.getByRole("list", {
    name: "La nueva contraseña debe tener",
  });
  await expect(rules.locator("li.ok")).toHaveCount(2); // minúscula y usuario
  await expect(page.getByText("Seguridad:")).toContainText("Muy débil");
  await expect(save).toBeDisabled();

  await fresh.fill("Obra-Segura-2026");
  await expect(rules.locator("li:not(.ok)")).toHaveCount(0);
  await expect(page.getByText("Seguridad:")).toContainText("Fuerte");
  await page.locator("#repeat-password").fill("Obra-Segura-202");
  await expect(page.getByText("Las contraseñas no coinciden.")).toBeVisible();
  await expect(save).toBeDisabled();
  await page.locator("#repeat-password").fill("Obra-Segura-2026");
  await expect(page.getByText("Las contraseñas coinciden.")).toBeVisible();

  await page.getByRole("button", { name: "Mostrar nueva contraseña" }).click();
  await expect(fresh).toHaveAttribute("type", "text");

  await save.click();
  await expect(page.getByText("Contraseña actualizada.")).toBeVisible();
  await expect(page.locator("#current-password")).toHaveValue("");

  const login = await page.request.post("/api/auth/login", {
    data: { username: "ajustes", password: "Obra-Segura-2026" },
  });
  expect(login.status()).toBe(200);
});

test("Configuración: avisa si la contraseña actual no es correcta", async ({
  page,
}) => {
  await page.request.post("/api/auth/register", {
    data: { username: "ajustes-error", password: "frase de prueba larga" },
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Configuración" }).click();
  await page.locator("#current-password").fill("no es esta");
  await page.locator("#new-password").fill("Obra-Segura-2026");
  await page.locator("#repeat-password").fill("Obra-Segura-2026");
  await page.getByRole("button", { name: "Guardar contraseña" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "La contraseña actual no es correcta.",
  );
  // Still signed in.
  await expect(page.getByRole("heading", { name: "Tu cuenta" })).toBeVisible();
});

test("Cambiar de cuenta desde el menú de arriba", async ({ page }) => {
  await page.request.post("/api/auth/register", {
    data: { username: "primera", password: "frase de prueba larga" },
  });
  await page.request.post("/api/auth/logout");
  await page.request.post("/api/auth/register", {
    data: { username: "segunda", password: "frase de prueba larga" },
  });
  await page.goto("/");
  const menu = page.getByRole("button", { name: "Tu cuenta: segunda" });
  await menu.click();
  await expect(page.getByRole("menu", { name: "Tu cuenta" })).toContainText(
    "Conectado como segunda",
  );
  // Arrow keys move between the options.
  await expect(
    page.getByRole("menuitem", { name: "Configuración" }),
  ).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(
    page.getByRole("menuitem", { name: "Cambiar de cuenta" }),
  ).toBeFocused();
  // Escape closes it.
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);

  await menu.click();
  await page.getByRole("menuitem", { name: "Cambiar de cuenta" }).click();
  // Back at the sign-in screen with an empty form.
  const user = page.getByLabel("Nombre de usuario o correo electrónico");
  await expect(user).toHaveValue("");
  await expect(user).toBeFocused();
  await user.fill("primera");
  await page.locator("#civil-password").fill("frase de prueba larga");
  await page.getByRole("button", { name: "Iniciar sesión" }).click();
  await expect(
    page.getByRole("button", { name: "Tu cuenta: primera" }),
  ).toBeVisible();

  // «Configuración» from the same menu.
  await page.getByRole("button", { name: "Tu cuenta: primera" }).click();
  await page.getByRole("menuitem", { name: "Configuración" }).click();
  await expect(page.getByRole("heading", { name: "Tu cuenta" })).toBeVisible();
});

test("Espacio usado al pie del menú", async ({ page }) => {
  await page.request.post("/api/auth/register", {
    data: { username: "espacio", password: "frase de prueba larga" },
  });
  await page.goto("/");
  const card = page.getByRole("region", { name: "Espacio usado" });
  await expect(card).toContainText("Espacio usado");
  await expect(card).toContainText("Tus proyectos ocupan");
  await expect(card).toContainText("%");
  // The ✕ folds it to one line, which opens it again; it stays folded
  // after reloading.
  await card.getByRole("button", { name: "Reducir el espacio usado" }).click();
  await expect(card).toHaveCount(0);
  const folded = page.getByRole("button", {
    name: /^Espacio usado: .*Mostrar detalle$/,
  });
  await expect(folded).toBeVisible();
  await page.reload();
  await expect(folded).toBeVisible();
  await folded.click();
  await expect(
    page.getByRole("region", { name: "Espacio usado" }),
  ).toContainText("Tus proyectos ocupan");
});
