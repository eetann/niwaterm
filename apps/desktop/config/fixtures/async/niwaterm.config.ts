interface Missing {
  nothing: { here(): Promise<void> };
}

export default {
  later: () => new Promise((resolve) => setTimeout(() => resolve("later"), 10)),
  missing: async (niwa: Missing) => {
    try {
      await niwa.nothing.here();
      return "no error";
    } catch (e) {
      return `caught: ${(e as Error).message}`;
    }
  },
  fail: async () => {
    throw new Error("boom");
  },
};
