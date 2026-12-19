import { define } from "gunshi";
import clearCommand from "./clear";
import setCommand from "./set";

export default define({
  name: "auto-zoom",
  description: "フォーカスしている間だけタイルをズームするタブの設定・解除",
  subCommands: { set: setCommand, clear: clearCommand },
  run: () => {
    console.log('Run "niwa tab auto-zoom --help" for available subcommands.');
  },
});
