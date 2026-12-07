const loginState = document.querySelector("#loginState");
const discordButton = document.querySelector(".discord");
const form = document.querySelector("#registerForm");
const message = document.querySelector("#registerMessage");

async function api(url, options = {}) {
  const response = await fetch(url, { credentials: "same-origin", ...options, headers: { "Content-Type": "application/json", ...(options.headers || {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Ocurrió un error.");
  return data;
}
async function loadUser() {
  try {
    const { user } = await api("/api/me");
    if (!user) return;
    loginState.textContent = `Sesión iniciada como ${user.globalName}.`;
    discordButton.hidden = true;
    form.hidden = false;
  } catch {}
}
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  message.textContent = "Enviando inscripción…";
  const data = Object.fromEntries(new FormData(form));
  try {
    const result = await api("/api/register", { method: "POST", body: JSON.stringify(data) });
    message.textContent = result.message;
    form.reset();
  } catch (err) { message.textContent = err.message; }
});
async function loadMatches() {
  const container = document.querySelector("#matches");
  try {
    const { matches } = await api("/api/public/matches");
    if (!matches.length) return;
    container.innerHTML = matches.map(m => `
      <article class="match-card">
        <p class="eyebrow">${escapeHtml(m.round_name)} · PARTIDO ${m.match_number}</p>
        <div class="match-row"><span>${escapeHtml(m.player_a || "Por definir")}</span><b>VS</b><span>${escapeHtml(m.player_b || "Por definir")}</span></div>
        <p class="winner">${m.winner ? `GANADOR: ${escapeHtml(m.winner)}` : "RESULTADO PENDIENTE"}</p>
      </article>`).join("");
  } catch { container.innerHTML = '<p class="muted">No se pudieron cargar los partidos.</p>'; }
}
function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
}
loadUser();
loadMatches();

