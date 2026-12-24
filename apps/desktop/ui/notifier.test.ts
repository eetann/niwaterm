import { expect, test } from "nsh/test";
import { notificationIdOf, tabOfNotificationId } from "./notifier";

test("通知のidから通知元のホストとタブを引き戻す", () => {
  expect(tabOfNotificationId(notificationIdOf(3, "tab-5"))).toEqual({
    hostId: null,
    tabId: "tab-5",
  });
  expect(tabOfNotificationId(notificationIdOf(4, "tab-5", "host-1"))).toEqual({
    hostId: "host-1",
    tabId: "tab-5",
  });
  expect(tabOfNotificationId(notificationIdOf(5))).toBeNull();
});
