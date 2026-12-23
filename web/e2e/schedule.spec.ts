import { test, expect, type Page } from "@playwright/test";

const rowOf = (page: Page, name: string) =>
  page.locator(".planner-row", { has: page.locator(`input[value="${name}"]`) });
const startOf = (page: Page, name: string) =>
  rowOf(page, name).locator(".date").first();

test("Arma un cronograma desde cero: pegar, fases, encadenar, hito, recalcular, guardar y exportar", async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  expect(
    (
      await page.request.post("/api/auth/register", {
        data: { username: "cronograma", password: "prueba de calendario" },
      })
    ).status(),
  ).toBe(201);
  await page.request.post("/api/projects", {
    data: { name: "Edificio Norte" },
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Programación", exact: true }).click();

  // 1. Project start, then five activities pasted from Excel.
  await page.getByLabel("Inicio del proyecto").fill("2026-11-02");
  const first = page.getByLabel("Primera actividad");
  await first.focus();
  await first.evaluate((el) => {
    const data = new DataTransfer();
    data.setData(
      "text/plain",
      "Actividad\tDuración\nExcavación\t3\nZapatas\t4\nColumnas\t5\nVigas\t4\nLosa\t3\n",
    );
    el.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await expect(page.locator('input[data-field="name"]')).toHaveCount(5);
  await expect(page.getByText("Se pegaron 5 actividades.")).toBeVisible();

  // 2. Two phases.
  const pick = (name: string) => page.getByLabel(`Seleccionar ${name}`).click();
  const phase = async (name: string, members: string[]) => {
    for (const m of members) await pick(m);
    await page.getByRole("button", { name: "Agrupar en fase" }).click();
    await page.getByLabel("Nombre de la nueva fase").fill(name);
    await page.getByRole("button", { name: "Crear fase" }).click();
  };
  await phase("Cimentación", ["Excavación", "Zapatas"]);
  await phase("Estructura", ["Columnas", "Vigas", "Losa"]);
  await expect(page.getByLabel("Nombre de la fase 1")).toHaveValue(
    "Cimentación",
  );
  await expect(page.getByLabel("Nombre de la fase 2")).toHaveValue(
    "Estructura",
  );

  // 3. Chain the five activities in order with one click.
  for (const m of ["Excavación", "Zapatas", "Columnas", "Vigas", "Losa"])
    await pick(m);
  await page.getByRole("button", { name: "Encadenar" }).click();
  await expect(rowOf(page, "Zapatas")).toContainText("Empieza cuando termine");
  await expect(rowOf(page, "Zapatas")).toContainText("FC");

  // 4. A delivery milestone after the slab, linked by searching its name.
  await page.getByRole("button", { name: "Hito", exact: true }).click();
  const milestone = page.locator('input[data-field="name"]').last();
  await milestone.fill("Entrega de obra");
  await page
    .getByLabel("Buscar predecesora de Entrega de obra")
    .fill("2.3 · Losa");
  await expect(startOf(page, "Losa")).toHaveText("24 nov");
  await expect(startOf(page, "Entrega de obra")).toHaveText("26 nov");
  await expect(
    rowOf(page, "Entrega de obra").locator(".milestone"),
  ).toBeVisible();
  await page.screenshot({ path: info.outputPath("cronograma.png") });

  // 5. Longer footings: successors move by working days, skipping weekends.
  const bar = rowOf(page, "Losa").locator(".bar");
  const before = await bar.evaluate((e) => parseFloat(e.style.left));
  await page.getByLabel("Duración en días laborables de Zapatas").fill("6");
  await expect(startOf(page, "Columnas")).toHaveText("13 nov");
  await expect(startOf(page, "Losa")).toHaveText("26 nov");
  await expect(startOf(page, "Entrega de obra")).toHaveText("30 nov");
  expect(await bar.evaluate((e) => parseFloat(e.style.left))).toBeGreaterThan(
    before,
  );
  await expect(page.getByLabel("Nombre de la fase 2")).toBeVisible();
  await expect(rowOf(page, "Estructura").first()).toBeDefined();

  // The detail explains the date: predecessor and the weekend in between.
  await rowOf(page, "Columnas").locator(".bar").click();
  const why = page.locator(".details-why");
  await expect(why).toContainText("Empieza cuando termine «Zapatas» (FC)");
  await expect(why).toContainText("sábado");

  // A link that would close a circle is refused on the cell itself.
  await page
    .getByLabel("Buscar predecesora de Excavación")
    .fill("2.4 · Entrega de obra");
  await expect(
    page.getByLabel("Buscar predecesora de Excavación"),
  ).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator(".planner-problem")).toHaveCount(0);
  await page
    .getByRole("button", {
      name: "Borrar la predecesora escrita en Excavación",
    })
    .click();

  // 6. Save, reload and export.
  await page.getByRole("button", { name: "Guardar cronograma" }).click();
  await expect(page.getByText("Cronograma guardado.")).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Programación", exact: true }).click();
  await expect(startOf(page, "Entrega de obra")).toHaveText("30 nov");
  await expect(page.getByLabel("Nombre de la fase 1")).toHaveValue(
    "Cimentación",
  );
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Exportar XML" }).click();
  const xml = await (await download).createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of xml!) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  expect(text).toContain("<Name>Entrega de obra</Name>");
  expect(text).toContain("<Milestone>1</Milestone>");
  expect(text).toContain("<Name>Estructura</Name>");
  expect(errors).toEqual([]);
});

test("Enter añade filas, Tab pasa de celda y el seguimiento compara el avance", async ({
  page,
}) => {
  await page.request.post("/api/auth/register", {
    data: { username: "teclado", password: "prueba de calendario" },
  });
  const { id } = await (
    await page.request.post("/api/projects", { data: { name: "Obra" } })
  ).json();
  await page.goto("/");
  await page.getByRole("button", { name: "Programación", exact: true }).click();
  await page.getByLabel("Inicio del proyecto").fill("2026-11-02");
  await page.getByLabel("Primera actividad").fill("Replanteo");
  await page.keyboard.press("Tab");
  await page.keyboard.type("2");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Instalaciones");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Control+a");
  await page.keyboard.type("3");
  await page.keyboard.press("Enter");
  await expect(page.locator('input[data-field="name"]')).toHaveCount(3);
  await expect(
    page.getByLabel("Duración en días laborables de Instalaciones"),
  ).toHaveValue("3");
  // A duration that is not a whole number is flagged on its cell.
  await page.getByLabel("Duración en días laborables de Replanteo").fill("dos");
  await expect(
    page.getByLabel("Duración en días laborables de Replanteo"),
  ).toHaveAttribute("aria-invalid", "true");
  await expect(
    page.getByRole("button", { name: "Guardar cronograma" }),
  ).toBeDisabled();
  await page.getByLabel("Duración en días laborables de Replanteo").fill("2");
  // The detail panel explains the activity in plain blocks.
  await page.getByLabel("Nombre de la actividad 1", { exact: true }).focus();
  const details = page.locator(".planner-details");
  await expect(details).toContainText("Resumen");
  await expect(details).toContainText("¿De qué depende?");
  await expect(details).toContainText("No depende de ninguna");
  await expect(details.getByLabel("% completado")).toHaveCount(0);
  await page.getByRole("button", { name: "Calendario y seguimiento" }).click();
  await page.getByLabel("Fecha de seguimiento (opcional)").fill("2026-11-02");
  await page.getByRole("button", { name: "Aplicar al cronograma" }).click();
  await page.getByRole("button", { name: "Guardar cronograma" }).click();
  await expect(page.getByText("Cronograma guardado.")).toBeVisible();
  const saved = await (await page.request.get(`/api/projects/${id}`)).json();
  expect(saved.plan.tasks.map((t: { name: string }) => t.name)).toEqual([
    "Replanteo",
    "Instalaciones",
  ]);
  expect(saved.plan.status_date).toBe("2026-11-02");
  expect(saved.schedule[0].planned).toBe(50);
  // Clearing a saved activity's name is an error, not a silent delete.
  const name = page.getByLabel("Nombre de la actividad 1", { exact: true });
  await name.fill("");
  await expect(name).toHaveAttribute("aria-invalid", "true");
  await expect(
    page.getByRole("button", { name: "Guardar cronograma" }),
  ).toBeDisabled();
  await name.fill("Replanteo");
  await expect(name).not.toHaveAttribute("aria-invalid", "true");
});

test("Como en Project: fechas en la tabla, predecesoras por número y enlazar arrastrando", async ({
  page,
}) => {
  await page.request.post("/api/auth/register", {
    data: { username: "como-project", password: "prueba de calendario" },
  });
  await page.request.post("/api/projects", { data: { name: "Obra" } });
  await page.goto("/");
  await page.getByRole("button", { name: "Programación", exact: true }).click();
  await page.getByLabel("Inicio del proyecto").fill("2026-11-02");
  await page.getByLabel("Primera actividad").fill("Desmonte y limpieza");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Zapatas");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Columnas");
  const date = (field: "Inicio" | "Fin", name: string) =>
    page.getByRole("button", { name: new RegExp(`^${field} de ${name}:`) });

  // The «Actividad» column can be widened by dragging its header edge.
  const grip = page.getByRole("separator", {
    name: "Ancho de la columna Actividad",
  });
  const g = (await grip.boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + 80, g.y + g.height / 2, { steps: 4 });
  await page.mouse.up();
  expect(Number(await grip.getAttribute("aria-valuenow"))).toBeGreaterThan(280);
  await grip.dblclick();
  await expect(grip).toHaveAttribute("aria-valuenow", "220");

  // Typing a finish changes the duration (working days, weekend skipped).
  await date("Fin", "Desmonte y limpieza").click();
  await page.getByLabel("Fin de Desmonte y limpieza").fill("2026-11-10");
  await page.keyboard.press("Enter");
  await expect(
    page.getByLabel("Duración en días laborables de Desmonte y limpieza"),
  ).toHaveValue("7");

  // Typing a start sets «no empezar antes de» that date.
  await date("Inicio", "Columnas").click();
  await page.getByLabel("Inicio de Columnas").fill("2026-11-18");
  await page.keyboard.press("Enter");
  await expect(date("Inicio", "Columnas")).toHaveText("18 nov");

  // Predecessor typed by number, with a lag, as in Project.
  const preds = page.getByLabel("Buscar predecesora de Zapatas");
  await preds.fill("1+2");
  await preds.press("Enter");
  await expect(date("Inicio", "Zapatas")).toHaveText("13 nov");
  const row = page.locator(".planner-row", {
    has: page.locator('input[value="Zapatas"]'),
  });
  await expect(row).toContainText("Empieza cuando termine (+2 d)");
  // An unknown number is reported on the cell.
  const own = page.getByLabel("Buscar predecesora de Columnas");
  await own.fill("9");
  await own.press("Enter");
  await expect(own).toHaveAttribute("aria-invalid", "true");
  // The red cell can be cleared with its button.
  await page
    .getByRole("button", { name: "Borrar la predecesora escrita en Columnas" })
    .click();
  await expect(own).toHaveValue("");
  await expect(own).not.toHaveAttribute("aria-invalid", "true");

  // Drag from the «Zapatas» bar onto the «Columnas» row to link them.
  const from = row.locator(".bar");
  const to = page
    .locator(".planner-row", { has: page.locator('input[value="Columnas"]') })
    .locator(".planner-track");
  const a = (await from.boundingBox())!;
  const b = (await to.boundingBox())!;
  await page.mouse.move(a.x + a.width - 3, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + 40, b.y + b.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect(
    page.getByText("«Columnas» empezará cuando termine «Zapatas»."),
  ).toBeVisible();
  await expect(date("Inicio", "Columnas")).toHaveText("18 nov");

  // A link that would close a circle is refused right away.
  const first = page.getByLabel("Buscar predecesora de Desmonte y limpieza");
  await first.fill("3");
  await first.press("Enter");
  await expect(first).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator(".planner-problem")).toHaveCount(0);
  await page
    .getByRole("button", {
      name: "Borrar la predecesora escrita en Desmonte y limpieza",
    })
    .click();
  // Dragging back from «Columnas» onto «Zapatas» is refused too.
  const back = page
    .locator(".planner-row", { has: page.locator('input[value="Columnas"]') })
    .locator(".bar");
  const c = (await back.boundingBox())!;
  const z = (await row.locator(".planner-track").boundingBox())!;
  await page.mouse.move(c.x + c.width - 3, c.y + c.height / 2);
  await page.mouse.down();
  await page.mouse.move(z.x + 40, z.y + z.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect(page.getByText(/se formaría un círculo/)).toBeVisible();
  await expect(page.locator(".planner-problem")).toHaveCount(0);

  // Both fixed dates set: the panel offers to fit the duration to them.
  await page.getByLabel("Nombre de la actividad 1", { exact: true }).focus();
  await page.getByLabel("No empezar antes del").fill("2026-11-16");
  await page.getByLabel("Terminar exactamente el").fill("2026-11-19");
  await page.getByRole("button", { name: /Que dure del/ }).click();
  await expect(
    page.getByLabel("Duración en días laborables de Desmonte y limpieza"),
  ).toHaveValue("4");
  await expect(date("Inicio", "Desmonte y limpieza")).toHaveText("16 nov");

  // A start earlier than its predecessor allows is explained, with a way out.
  await expect(date("Inicio", "Zapatas")).toHaveText("24 nov");
  await date("Inicio", "Zapatas").click();
  await page.getByLabel("Inicio de Zapatas").fill("2026-11-20");
  await page.keyboard.press("Enter");
  await expect(
    page.getByText(
      /«Zapatas» no puede empezar el .*20 de nov porque depende de «Desmonte y limpieza»/,
    ),
  ).toBeVisible();
  await expect(date("Inicio", "Zapatas")).toHaveText("24 nov");
  await page.getByRole("button", { name: /Quitar el vínculo con/ }).click();
  await expect(date("Inicio", "Zapatas")).toHaveText("20 nov");
});

test("Deshacer y rehacer cambios del cronograma", async ({ page }) => {
  await page.request.post("/api/auth/register", {
    data: { username: "historial", password: "prueba de calendario" },
  });
  await page.request.post("/api/projects", { data: { name: "Obra" } });
  await page.goto("/");
  await page.getByRole("button", { name: "Programación", exact: true }).click();
  await page.getByLabel("Inicio del proyecto").fill("2026-11-02");
  await page.getByLabel("Primera actividad").fill("Excavación");
  const undo = page.getByRole("button", { name: "Deshacer" });
  const redo = page.getByRole("button", { name: "Rehacer" });
  await expect(redo).toBeDisabled();

  const days = page.getByLabel("Duración en días laborables de Excavación");
  await days.fill("5");
  await page.waitForTimeout(1600); // a separate step from the typing above
  await days.fill("9");
  await expect(days).toHaveValue("9");

  // Ctrl+Z goes back one step, Ctrl+Y forward again.
  await page.keyboard.press("Control+z");
  await expect(days).toHaveValue("5");
  await expect(page.getByText("Se deshizo el último cambio.")).toBeVisible();
  await page.keyboard.press("Control+y");
  await expect(days).toHaveValue("9");

  // The buttons do the same; undoing everything leaves nothing to save.
  await undo.click();
  await expect(days).toHaveValue("5");
  await expect(redo).toBeEnabled();
  for (let i = 0; i < 10 && (await undo.isEnabled()); i++) await undo.click();
  await expect(undo).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Guardar cronograma" }),
  ).toBeDisabled();
});

test("Imprimir o guardar el cronograma en PDF", async ({ page }, info) => {
  await page.addInitScript(() => {
    (window as unknown as { printed: number }).printed = 0;
    window.print = () => {
      (window as unknown as { printed: number }).printed++;
    };
  });
  await page.request.post("/api/auth/register", {
    data: { username: "imprimir", password: "prueba de calendario" },
  });
  await page.request.post("/api/projects", {
    data: { name: "Edificio Las Palmas" },
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Programación", exact: true }).click();
  await page.getByLabel("Inicio del proyecto").fill("2026-11-02");
  await page.getByLabel("Primera actividad").fill("Excavación");
  await page.keyboard.press("Tab");
  await page.keyboard.type("5");
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Zapatas");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Entrega cimentación");
  await page
    .getByLabel("Duración en días laborables de Entrega cimentación")
    .fill("0");
  for (const [name, pred] of [
    ["Zapatas", "1"],
    ["Entrega cimentación", "2"],
  ]) {
    const box = page.getByLabel(`Buscar predecesora de ${name}`);
    await box.fill(pred);
    await box.press("Enter");
  }
  const print = page.getByRole("button", { name: "Imprimir / PDF" });
  await expect(print).toBeEnabled();
  await print.click();
  // It first asks which arrows to include.
  await page.getByRole("button", { name: /^Todas las flechas/ }).click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { printed: number }).printed),
    )
    .toBe(1);
  const sheet = page.locator(".print-root");
  // Hidden on screen, so look it up without roles.
  await expect(sheet.locator("h1")).toHaveText("Edificio Las Palmas");
  await expect(sheet.locator("tbody tr")).toHaveCount(3);
  await expect(sheet).toContainText("incluye cambios sin guardar");
  await expect(sheet.locator(".print-milestone").first()).toBeAttached();
  // Dependency arrows are printed too (two links: two arrowheads).
  await expect(sheet.locator(".print-arrow")).toHaveCount(2);
  // With the predecessors written out, as in Project.
  await expect(sheet.locator("tbody tr").nth(1).locator(".p-pred")).toHaveText(
    "1",
  );

  // On paper only the sheet shows.
  await page.emulateMedia({ media: "print" });
  await expect(sheet).toBeVisible();
  await expect(page.locator("#root")).toBeHidden();
  await page.pdf({
    path: info.outputPath("cronograma.pdf"),
    landscape: true,
    format: "A4",
  });

  // Closing the print dialog removes it.
  await page.emulateMedia({ media: "screen" });
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  await expect(sheet).toHaveCount(0);
});

test("Importar un XML de Microsoft Project", async ({ page }) => {
  await page.request.post("/api/auth/register", {
    data: { username: "importar", password: "prueba de calendario" },
  });
  const project = await (
    await page.request.post("/api/projects", { data: { name: "Obra" } })
  ).json();
  const xml = `<?xml version="1.0"?>
<Project xmlns="http://schemas.microsoft.com/project">
  <StartDate>2027-01-04T08:00:00</StartDate>
  <Tasks>
    <Task><UID>10</UID><Name>Obra gris</Name><OutlineLevel>1</OutlineLevel><Summary>1</Summary></Task>
    <Task><UID>11</UID><Name>Muros</Name><OutlineLevel>2</OutlineLevel><Duration>PT24H0M0S</Duration></Task>
    <Task><UID>12</UID><Name>Pañete</Name><OutlineLevel>2</OutlineLevel><Duration>PT16H0M0S</Duration>
      <PredecessorLink><PredecessorUID>11</PredecessorUID><Type>1</Type></PredecessorLink>
      <PredecessorLink><PredecessorUID>10</PredecessorUID><Type>1</Type></PredecessorLink></Task>
  </Tasks>
</Project>`;
  await page.goto("/");
  await page.getByRole("button", { name: "Programación", exact: true }).click();
  await page.getByLabel("Inicio del proyecto").fill("2026-11-02");
  await page.getByLabel("Primera actividad").fill("Algo que se reemplaza");

  await page.locator('input[type="file"][accept*=".xml"]').setInputFiles({
    name: "Desde Project.xml",
    mimeType: "application/xml",
    buffer: Buffer.from(xml),
  });
  await expect(
    page.getByText("Se importaron 2 actividades de «Desde Project.xml»"),
  ).toBeVisible();
  await expect(page.getByText("vínculos con tareas resumen")).toBeVisible();
  await expect(page.getByLabel("Nombre de la fase 1")).toHaveValue("Obra gris");
  await expect(page.getByLabel("Inicio del proyecto")).toHaveValue(
    "2027-01-04",
  );
  await expect(
    page.getByRole("button", { name: /^Inicio de Pañete:/ }),
  ).toHaveText("7 ene");
  await expect(
    page.locator('input[value="Algo que se reemplaza"]'),
  ).toHaveCount(0);

  // Undo brings back what was there; redo the import and save it.
  await page.getByRole("button", { name: "Deshacer" }).click();
  await expect(
    page.locator('input[value="Algo que se reemplaza"]'),
  ).toHaveCount(1);
  await page.getByRole("button", { name: "Rehacer" }).click();
  await page.getByRole("button", { name: "Guardar cronograma" }).click();
  await expect(page.getByText("Cronograma guardado.")).toBeVisible();
  const saved = await (
    await page.request.get(`/api/projects/${project.id}`)
  ).json();
  expect(saved.plan.tasks.map((t: { name: string }) => t.name)).toEqual([
    "Muros",
    "Pañete",
  ]);

  // A file that is not from Project is explained.
  await page.locator('input[type="file"][accept*=".xml"]').setInputFiles({
    name: "otro.xml",
    mimeType: "application/xml",
    buffer: Buffer.from("<root/>"),
  });
  await expect(page.getByRole("alert")).toContainText("Microsoft Project");
});

test("Cambiar el orden de las filas arrastrándolas", async ({ page }) => {
  await page.request.post("/api/auth/register", {
    data: { username: "ordenar", password: "prueba de calendario" },
  });
  await page.request.post("/api/projects", { data: { name: "Obra" } });
  await page.goto("/");
  await page.getByRole("button", { name: "Programación", exact: true }).click();
  await page.getByLabel("Inicio del proyecto").fill("2026-11-02");
  await page.getByLabel("Primera actividad").fill("Columnas");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Zapatas");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Vigas");
  const order = () =>
    page
      .locator("[data-row-task] input[aria-label^='Nombre de la actividad']")
      .evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
  await expect.poll(order).toEqual(["Columnas", "Zapatas", "Vigas"]);

  // Drag «Zapatas» by its handle above «Columnas».
  const grip = page.getByRole("button", { name: /^Mover Zapatas/ });
  const target = page.locator("[data-row-task]").first();
  const g = (await grip.boundingBox())!;
  const t = (await target.boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(t.x + 200, t.y + 4, { steps: 6 });
  await page.mouse.up();
  await expect.poll(order).toEqual(["Zapatas", "Columnas", "Vigas"]);
  await expect(
    page.getByLabel("Nombre de la actividad 1", { exact: true }),
  ).toHaveValue("Zapatas");

  // With the keyboard: arrows on the handle.
  await page.getByRole("button", { name: /^Mover Vigas/ }).focus();
  await page.keyboard.press("ArrowUp");
  await expect.poll(order).toEqual(["Zapatas", "Vigas", "Columnas"]);
  await expect(
    page.getByRole("button", { name: /^Mover Vigas/ }),
  ).toBeFocused();

  // And Ctrl+Z puts it back.
  await page.keyboard.press("Control+z");
  await expect.poll(order).toEqual(["Zapatas", "Columnas", "Vigas"]);
});

test("Fecha límite: avisa sin mover la actividad", async ({ page }) => {
  await page.request.post("/api/auth/register", {
    data: { username: "limite", password: "prueba de calendario" },
  });
  await page.request.post("/api/projects", { data: { name: "Obra" } });
  await page.goto("/");
  await page.getByRole("button", { name: "Programación", exact: true }).click();
  await page.getByLabel("Inicio del proyecto").fill("2026-11-02");
  await page.getByLabel("Primera actividad").fill("Losa");
  await page.getByLabel("Duración en días laborables de Losa").fill("5");
  const finish = page.getByRole("button", { name: /^Fin de Losa:/ });
  await expect(finish).toHaveText("6 nov");

  await page.getByLabel("Nombre de la actividad 1", { exact: true }).focus();
  await page
    .getByLabel("Fecha límite (solo avisa)", { exact: true })
    .fill("2026-11-04");
  await expect(
    page.getByText("2 días laborables después de su fecha límite"),
  ).toBeVisible();
  // Same dates: it only warns.
  await expect(finish).toHaveText("6 nov");
  await expect(finish).toHaveClass(/late/);
  await expect(page.locator(".deadline-mark.late")).toHaveCount(1);

  await page
    .getByLabel("Fecha límite (solo avisa)", { exact: true })
    .fill("2026-11-09");
  await expect(page.getByText("Cumple su fecha límite")).toBeVisible();
  await expect(page.locator(".deadline-mark:not(.late)")).toHaveCount(1);
  await expect(finish).not.toHaveClass(/late/);
});

test("Acercar, alejar y mover el Gantt", async ({ page }) => {
  await page.request.post("/api/auth/register", {
    data: { username: "zoom", password: "prueba de calendario" },
  });
  await page.request.post("/api/projects", { data: { name: "Obra" } });
  await page.goto("/");
  await page.getByRole("button", { name: "Programación", exact: true }).click();
  await page.getByLabel("Inicio del proyecto").fill("2026-11-02");
  await page.getByLabel("Primera actividad").fill("Larga");
  await page.getByLabel("Duración en días laborables de Larga").fill("120");
  await page
    .getByLabel("Nombre de la actividad 1", { exact: true })
    .press("Enter");
  await page.keyboard.type("Corta");
  const bar = page.locator(".planner-track .bar").first();
  const width = async () => (await bar.boundingBox())!.width;
  // Wait for the 120-day bar (over 1,300 px at the week scale).
  await expect.poll(width).toBeGreaterThan(1000);
  const before = await width();

  await page.getByRole("button", { name: "Acercar" }).click();
  await expect.poll(width).toBeGreaterThan(before * 1.2);
  await expect(page.getByLabel("Escala")).toHaveValue("custom");
  await page.getByRole("button", { name: "Alejar" }).click();
  await page.getByRole("button", { name: "Alejar" }).click();
  await expect.poll(width).toBeLessThan(before);

  // Ctrl + wheel over the chart zooms in.
  const now = await width();
  const track = page.locator(".planner-track").first();
  const t = (await track.boundingBox())!;
  await page.mouse.move(t.x + 60, t.y + t.height / 2);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -200);
  await page.keyboard.up("Control");
  await expect.poll(width).toBeGreaterThan(now);

  // Dragging empty chart space scrolls it.
  await page.getByLabel("Escala").selectOption("day");
  const pane = page.locator(".planner-scroll");
  const left0 = await pane.evaluate((el) => el.scrollLeft);
  // The «Corta» row is empty past its one-day bar.
  const row = (await page.locator(".planner-track").nth(1).boundingBox())!;
  const y = row.y + 6;
  await page.mouse.move(t.x + 400, y);
  await page.mouse.down();
  await page.mouse.move(t.x + 150, y, { steps: 5 });
  await page.mouse.up();
  await expect
    .poll(() => pane.evaluate((el) => el.scrollLeft))
    .toBeGreaterThan(left0 + 100);
  await expect(page.getByLabel("Escala")).toHaveValue("day");
});

test("La leyenda del Gantt explica cada color", async ({ page }) => {
  await page.request.post("/api/auth/register", {
    data: { username: "leyenda", password: "prueba de calendario" },
  });
  await page.request.post("/api/projects", { data: { name: "Obra" } });
  await page.goto("/");
  await page.getByRole("button", { name: "Programación", exact: true }).click();
  const critical = page.getByRole("button", {
    name: "Ruta crítica: ¿qué significa?",
  });
  await critical.click();
  await expect(critical).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#legend-explanation")).toContainText(
    "se mueve el final de la obra",
  );
  // Another item replaces it; the same one or Escape closes it.
  await page.getByRole("button", { name: "Hito: ¿qué significa?" }).click();
  await expect(page.locator("#legend-explanation")).toContainText(
    "sin duración",
  );
  await page.keyboard.press("Escape");
  await expect(page.locator("#legend-explanation")).toBeEmpty();
});

test("Elegir el color de las barras desde la leyenda", async ({ page }) => {
  await page.request.post("/api/auth/register", {
    data: { username: "colores", password: "prueba de calendario" },
  });
  const project = await (
    await page.request.post("/api/projects", { data: { name: "Obra" } })
  ).json();
  await page.goto("/");
  await page.getByRole("button", { name: "Programación", exact: true }).click();
  await page.getByLabel("Inicio del proyecto").fill("2026-11-02");
  await page.getByLabel("Primera actividad").fill("Excavación");
  const bar = page.locator(".planner-track .bar").first();
  await expect(bar).toBeVisible();

  await page
    .getByRole("button", { name: "Ruta crítica: ¿qué significa?" })
    .click();
  await page.getByLabel("Color", { exact: true }).fill("#1d4ed8");
  await expect(bar).toHaveCSS("background-color", "rgb(29, 78, 216)");
  await page.getByRole("button", { name: "Guardar cronograma" }).click();
  await expect(page.getByText("Cronograma guardado.")).toBeVisible();
  const saved = await (
    await page.request.get(`/api/projects/${project.id}`)
  ).json();
  expect(saved.plan.colors).toEqual({ critical: "#1d4ed8" });

  // Back to the original color.
  await page
    .getByRole("button", { name: "Ruta crítica: ¿qué significa?" })
    .click();
  await page.getByRole("button", { name: "Color original" }).click();
  await expect(bar).toHaveCSS("background-color", "rgb(181, 83, 42)");
});

test("Botón Colores en la barra de herramientas", async ({ page }) => {
  await page.request.post("/api/auth/register", {
    data: { username: "paleta", password: "prueba de calendario" },
  });
  await page.request.post("/api/projects", { data: { name: "Obra" } });
  await page.goto("/");
  await page.getByRole("button", { name: "Programación", exact: true }).click();
  await page.getByLabel("Inicio del proyecto").fill("2026-11-02");
  await page.getByLabel("Primera actividad").fill("Excavación");
  const bar = page.locator(".planner-track .bar").first();
  await expect(bar).toBeVisible();
  await page.getByRole("button", { name: "Colores" }).click();
  const panel = page.getByRole("group", { name: "Colores del Gantt" });
  await panel.getByLabel("Ruta crítica").fill("#7c3aed");
  await expect(bar).toHaveCSS("background-color", "rgb(124, 58, 237)");
  await panel
    .getByRole("button", { name: "Volver a los colores originales" })
    .click();
  await expect(bar).toHaveCSS("background-color", "rgb(181, 83, 42)");
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
});

test("Vínculos: resaltar al pasar el mouse y elegir cuáles mostrar", async ({
  page,
}) => {
  await page.request.post("/api/auth/register", {
    data: { username: "vinculos", password: "prueba de calendario" },
  });
  await page.request.post("/api/projects", { data: { name: "Obra" } });
  await page.goto("/");
  await page.getByRole("button", { name: "Programación", exact: true }).click();
  await page.getByLabel("Inicio del proyecto").fill("2026-11-02");
  await page.getByLabel("Primera actividad").fill("A");
  for (const name of ["B", "C"]) {
    await page.keyboard.press("Enter");
    await page.keyboard.type(name);
  }
  for (const [name, pred] of [
    ["B", "1"],
    ["C", "2"],
  ]) {
    const box = page.getByLabel(`Buscar predecesora de ${name}`);
    await box.fill(pred);
    await box.press("Enter");
  }
  const links = page.locator(".planner-links > path");
  await expect(links).toHaveCount(2);
  // Hovering B highlights both its links; hovering A, only its own.
  await page
    .locator("[data-row-task]")
    .nth(1)
    .hover({ position: { x: 600, y: 10 } });
  await expect(page.locator(".planner-links > path.related")).toHaveCount(2);
  await page
    .locator("[data-row-task]")
    .nth(0)
    .hover({ position: { x: 600, y: 10 } });
  await expect(page.locator(".planner-links > path.related")).toHaveCount(1);
  await expect(page.locator(".planner-links > path.faded")).toHaveCount(1);

  const view = page.getByLabel("Vínculos");
  await view.selectOption("none");
  await expect(links).toHaveCount(0);
  await view.selectOption("all");
  await expect(links).toHaveCount(2);
});

test("Un círculo que ya existe se quita con un clic desde el aviso", async ({
  page,
}) => {
  await page.request.post("/api/auth/register", {
    data: { username: "circulo", password: "prueba de calendario" },
  });
  const { id } = await (
    await page.request.post("/api/projects", { data: { name: "Obra" } })
  ).json();
  // An unsaved draft from before the check existed, with a circle in it.
  await page.goto("/");
  const project = await (await page.request.get(`/api/projects/${id}`)).json();
  const plan = {
    ...project.plan,
    start: "2026-11-02",
    tasks: [
      {
        id: 1,
        wbs: "1",
        name: "Hidrolavadora",
        duration: 3,
        links: [{ predecessor: 2, relation: "SS", lag: 0 }],
      },
      {
        id: 2,
        wbs: "2",
        name: "Excavación",
        duration: 5,
        links: [{ predecessor: 1, relation: "FS", lag: 0 }],
      },
    ],
  };
  await page.evaluate(
    ([id, revision, plan]) =>
      sessionStorage.setItem(
        `civil-plan-draft:${id}`,
        JSON.stringify({ revision, plan }),
      ),
    [id, project.project.revision, plan] as const,
  );
  await page.reload();
  await page.getByRole("button", { name: "Programación", exact: true }).click();
  const alert = page.locator(".planner-problem");
  await expect(alert).toContainText("Dependencia circular");
  await alert
    .getByRole("button", {
      name: "Quitar: «Excavación» depende de «Hidrolavadora»",
    })
    .click();
  await expect(alert).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /^Inicio de Excavación:/ }),
  ).toHaveText("2 nov");
});

test("Si exportar falla, la página dice por qué", async ({ page }) => {
  await page.request.post("/api/auth/register", {
    data: { username: "exportar", password: "prueba de calendario" },
  });
  await page.request.post("/api/projects", { data: { name: "Obra" } });
  await page.goto("/");
  await page.getByRole("button", { name: "Programación", exact: true }).click();
  await page.getByLabel("Primera actividad").fill("Excavación");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Guardar cronograma" }).click();
  await expect(page.getByText("Cronograma guardado.")).toBeVisible();
  await page.route(/schedule\.xml$/, (route) =>
    route.fulfill({ status: 503, body: "" }),
  );
  await page.getByRole("button", { name: "Exportar XML" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "No se exportó el cronograma: el servidor respondió 503",
  );
  await page.unroute(/schedule\.xml$/);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Exportar XML" }).click();
  expect((await download).suggestedFilename()).toBe("Cronograma.xml");
});
