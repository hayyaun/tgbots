import { describe, expect, it } from "vitest";
import { renderTaskCard } from "../src/taskbot/cards";
import { harness } from "./support/taskbot-harness";

const segmenter = new Intl.Segmenter("fa", { granularity: "grapheme" });
const length = (text: string) => Array.from(segmenter.segment(text)).length;
const decode = (text: string) => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
async function render(title: string, description: string) {
  const h = await harness();
  await h.message();
  const task = [...h.store.records.values()][0];
  const html = renderTaskCard({ ...task, title, description });
  const match = html.match(/^<p><b>(.*?)<\/b><\/p><p>(.*?)<\/p>/)!;
  return { html, title: match[1].split("<br>").map(decode), description: match[2].split("<br>").map(decode) };
}

describe("Task card title and description wrapping", () => {
  it("counts the status and task number in the title's 68-character limit", async () => {
    const prefix = "⏳ #1 ";
    const title = "ا".repeat(68 - length(prefix)) + " بعدی";
    const card = await render(title, "توضیح کوتاه");
    expect(card.title).toEqual([prefix + "ا".repeat(68 - length(prefix)), "بعدی"]);
    expect(card.description).toEqual(["توضیح کوتاه"]);
  });
  it("moves whole words before the description overflows and preserves explicit blank lines", async () => {
    const description = "ا".repeat(62) + " سلام دنیا\n\nخط بعد";
    const card = await render("عنوان", description);
    expect(card.description).toEqual(["ا".repeat(62) + " سلام", "دنیا", "", "خط بعد"]);
  });
  it.each([68, 69, 136, 137])("splits a single %i-character word only when it exceeds 68", async (size) => {
    const word = "ک".repeat(size);
    const card = await render("عنوان", word);
    expect(card.description.join("")).toBe(word);
    expect(card.description.map(length)).toEqual(
      size <= 68 ? [size] : size === 69 ? [68, 1] : size === 136 ? [68, 68] : [68, 68, 1],
    );
    expect(card.description.every((line) => length(line) <= 68)).toBe(true);
  });
  it("keeps emoji sequences and Persian combining characters intact when splitting long words", async () => {
    for (const character of ["👨‍👩‍👧‍👦", "✏️", "نِ"]) {
      const card = await render("عنوان", character.repeat(69));
      expect(card.description).toEqual([character.repeat(68), character]);
    }
  });
  it("escapes content after wrapping without counting HTML entities as extra characters", async () => {
    const word = "&".repeat(68);
    const card = await render("<script>عنوان</script>", word + " <بعدی>");
    expect(card.description).toEqual([word, "<بعدی>"]);
    expect(card.html).toContain("&lt;script&gt;عنوان&lt;/script&gt;");
    expect(card.html).not.toContain("<script>");
    expect(card.html).toContain("&amp;".repeat(68) + "<br>&lt;بعدی&gt;");
  });
  it("normalizes CRLF and spacing while preserving Persian words with joining controls", async () => {
    const card = await render("عنوان", "می\u200cخواهیم   انجامش بدیم\r\nسطر دوم");
    expect(card.description).toEqual(["می\u200cخواهیم انجامش بدیم", "سطر دوم"]);
  });
});
