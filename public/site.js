/* App bar on every page: fill in the GitHub star count. The link works without it. */
(() => {
  const link = document.querySelector(".gh-link");
  const count = link?.querySelector("[data-gh-stars]");
  if (!count) return;

  const short = (n) => (n < 1000 ? String(n) : `${(n / 1000).toFixed(n < 10000 ? 1 : 0).replace(/\.0$/, "")}k`);

  fetch("/api/repo")
    .then((r) => r.json())
    .then((out) => {
      if (!out.ok || !Number.isInteger(out.stars)) throw new Error("no star count");
      count.textContent = short(out.stars);
      link.setAttribute("aria-label", `Pawnstorm on GitHub, ${out.stars} ${out.stars === 1 ? "star" : "stars"}`);
      link.classList.add("has-stars");
    })
    .catch(() => {
      link.classList.add("no-stars");
    });
})();
