import { define } from "gunshi";
import getHtmlCommand from "./get-html";
import getTextCommand from "./get-text";
import navigateCommand from "./navigate";
import reloadCommand from "./reload";
import screenshotCommand from "./screenshot";

export default define({
  name: "browser",
  description: "ブラウザタブのURL遷移・再読み込み・内容取得・スクリーンショット取得",
  subCommands: {
    navigate: navigateCommand,
    reload: reloadCommand,
    "get-html": getHtmlCommand,
    "get-text": getTextCommand,
    screenshot: screenshotCommand,
  },
  run: () => {
    console.log('Run "niwa browser --help" for available subcommands.');
  },
});
