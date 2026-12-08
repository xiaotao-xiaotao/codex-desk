export async function populateBrowserOptions(select, invoke, t, selected = "") {
  const browsers = await invoke("list_browsers");
  select.replaceChildren(new Option(t("browserSystemDefault"), ""));
  for (const browser of browsers) select.add(new Option(browser.name, browser.path));
  if (selected && !browsers.some((browser) => browser.path === selected)) {
    select.add(new Option(selected.split(/[\\/]/).filter(Boolean).pop() || selected, selected));
  }
  select.value = selected;
}
