import { expect, test } from "nsh/test";
import { wslProfilesFromOutput } from "./shell-profiles";

test("UTF-8で出たディストロの一覧をプロファイルにする", () => {
  expect(wslProfilesFromOutput("NixOS\r\nUbuntu-24.04\r\n")).toEqual([
    { id: "wsl-NixOS", name: "WSL: NixOS", command: "wsl.exe -d NixOS" },
    { id: "wsl-Ubuntu-24.04", name: "WSL: Ubuntu-24.04", command: "wsl.exe -d Ubuntu-24.04" },
  ]);
});

test("UTF-16LEで出た一覧（0x00混じり・読めなかったBOM）も読める", () => {
  const utf16 = "��N\0i\0x\0O\0S\0\r\0\n\0";
  expect(wslProfilesFromOutput(utf16).map((p) => p.command)).toEqual(["wsl.exe -d NixOS"]);
});
