import chrome from "@sparticuz/chromium";
import { chromium } from "playwright";
export async function open() {
  const browser = await chromium.launch({
    args: ["--no-sandbox"],
    executablePath: await chrome.executablePath(),
  });
  const page = await browser.newPage();
  page.on("pageerror", console.error);
  page.on("console", (m) => console.log(m.text().slice(0, 250)));
  return { browser, page };
}
