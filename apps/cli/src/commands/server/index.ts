import { define } from "gunshi";
import autostartCommand from "./autostart";
import killCommand from "./kill";
import remoteCommand from "./remote";
import statusCommand from "./status";
import stopCommand from "./stop";

export default define({
  name: "server",
  description:
    "タブのプロセスを持つサーバーの様子を見る・止める・別のPCから繋げるようにする・ログイン時に起動させる",
  subCommands: {
    status: statusCommand,
    stop: stopCommand,
    kill: killCommand,
    remote: remoteCommand,
    autostart: autostartCommand,
  },
  run: () => {
    console.log('Run "niwa server --help" for available subcommands.');
  },
});
