import { describe, expect, it } from "vitest";
import { renderTaskCard } from "../src/taskbot/cards";
import { harness } from "./support/taskbot-harness";

const decode = (text: string) => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
async function render(title: string, description: string) {
  const h = await harness();
  await h.message();
  const task = [...h.store.records.values()][0];
  const html = renderTaskCard({ ...task, title, description });
  const match = html.match(/^<p><b>(.*?)<\/b><\/p><p>(.*?)<\/p>/)!;
  return { html, title: match[1].split("<br>").map(decode), description: match[2].split("<br>").map(decode) };
}

describe("Task card text without forced wrapping", () => {
  it("keeps a long title and its status/number on one logical line", async () => {
    const title = "آماده کردن گزارش هفتگی کارهای گروه ".repeat(5).trim();
    const card = await render(title, "توضیح کوتاه");
    expect(card.title).toEqual(["⏳ #1 " + title]);
    expect(card.description).toEqual(["توضیح کوتاه"]);
  });
  it("preserves long paragraphs and only the explicit blank lines", async () => {
    const paragraph = "کاکو، کارهای این هفته رو بررسی کن و نتیجه رو واسه گروه بفرست. ".repeat(5).trim();
    const card = await render("عنوان", paragraph + "\n\nخط بعد");
    expect(card.description).toEqual([paragraph, "", "خط بعد"]);
  });
  it.each([68, 69, 136, 137])("keeps a single %i-character word intact", async (size) => {
    const word = "ک".repeat(size);
    const card = await render(word, word);
    expect(card.title).toEqual(["⏳ #1 " + word]);
    expect(card.description).toEqual([word]);
  });
  it("preserves emoji sequences and Persian combining characters without inserting breaks", async () => {
    for (const character of ["👨‍👩‍👧‍👦", "✏️", "نِ"]) {
      const card = await render("عنوان", character.repeat(69));
      expect(card.description).toEqual([character.repeat(69)]);
    }
  });
  it("still escapes HTML in long titles and descriptions", async () => {
    const word = "&".repeat(68);
    const card = await render("<script>عنوان</script>", word + " <بعدی>");
    expect(card.title).toEqual(["⏳ #1 <script>عنوان</script>"]);
    expect(card.description).toEqual([word + " <بعدی>"]);
    expect(card.html).toContain("&lt;script&gt;عنوان&lt;/script&gt;");
    expect(card.html).not.toContain("<script>");
    expect(card.html).toContain("&amp;".repeat(68) + " &lt;بعدی&gt;");
  });
  it("normalizes explicit CRLF/CR breaks while retaining spacing and joining controls", async () => {
    const card = await render("عنوان\r\nسطر دوم", "می\u200cخواهیم   انجامش بدیم\r\nسطر دوم\rسطر سوم");
    expect(card.title).toEqual(["⏳ #1 عنوان", "سطر دوم"]);
    expect(card.description).toEqual(["می\u200cخواهیم   انجامش بدیم", "سطر دوم", "سطر سوم"]);
  });
});
