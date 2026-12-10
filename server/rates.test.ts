import { expect, test } from "vitest";
import { parseEcbRates } from "./rates.js";

test("reads the ECB daily reference rates", () => {
  const xml = `<Cube><Cube time='2026-12-09'><Cube currency='USD' rate='1.0880'/><Cube currency='GBP' rate='0.83390'/></Cube></Cube>`;
  expect(parseEcbRates(xml)).toEqual({ date: "2026-12-09", perEuro: { EUR: 1, USD: 1.088, GBP: 0.8339 } });
  expect(parseEcbRates("<html>error</html>")).toBeNull();
});
