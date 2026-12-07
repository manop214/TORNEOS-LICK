const denied = document.querySelector("#adminDenied");
const content = document.querySelector("#adminContent");
const participantBox = document.querySelector("#participants");
const matchesBox = document.querySelector("#adminMatches");
const matchForm = document.querySelector("#matchForm");
const matchMessage = document.querySelector("#matchMessage");

async function api(url, options = {}) {
  const response = await fetch(url, { credentials: "same-origin", ...options, headers: { "Content-Type": "application/json", ...(options.headers || {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Error de solicitud.");
  return data;
}
function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
}
async function boot() {
  try {
    const { user } = await api("/api/me");
    if (!user || !user.isAdmin) {
      denied.textContent = "Acceso denegado. Inicia sesión con una cuenta que tenga el rol autorizado.";
      return;
    }
    denied.hidden = true;
    content.hidden = false;
    await Promise.all([loadParticipants(), loadMatches()]);
  } catch (err) { denied.textContent = err.message; }
}
async function loadParticipants() {
  const { participants } = await api("/api/admin/participants");
  if (!participants.length) { participantBox.innerHTML = "<p>Aún no hay inscripciones.</p>"; return; }
  participantBox.innerHTML = `<div class="table-wrap"><table><thead><tr><th>Jugador</th><th>Equipo</th><th>Modo</th><th>Estado</th><th>Acción</th></tr></thead><tbody>${participants.map(p => `
    <tr><td>${esc(p.discord_name)}</td><td>${esc(p.team_name)}</td><td>${esc(p.mode)}</td><td>${esc(p.status)}</td><td>
      <select data-status="${p.id}"><option value="pending" ${p.status==="pending"?"selected":""}>Pendiente</option><option value="approved" ${p.status==="approved"?"selected":""}>Aprobar</option><option value="rejected" ${p.status==="rejected"?"selected":""}>Rechazar</option></select>
      <button class="small-button" data-save="${p.id}">Guardar</button></td></tr>`).join("")}</tbody></table></div>`;
  participantBox.querySelectorAll("[data-save]").forEach(button => button.addEventListener("click", async () => {
    const id = button.dataset.save;
    const status = participantBox.querySelector(`[data-status="${id}"]`).value;
    try { await api(`/api/admin/participants/${id}`, { method: "PATCH", body: JSON.stringify({ status }) }); await loadParticipants(); }
    catch (err) { alert(err.message); }
  }));
}
async function loadMatches() {
  const { matches } = await api("/api/admin/matches");
  matchesBox.innerHTML = matches.length ? matches.map(m => `<div class="admin-match"><div><b>${esc(m.round_name)} #${m.match_number}</b><p>${esc(m.player_a || "Por definir")} vs ${esc(m.player_b || "Por definir")} · Ganador: ${esc(m.winner || "Pendiente")}</p></div><button class="small-button danger" data-delete="${m.id}">Eliminar</button></div>`).join("") : "<p>No hay partidos creados todavía.</p>";
  matchesBox.querySelectorAll("[data-delete]").forEach(button => button.addEventListener("click", async () => {
    if (!confirm("¿Eliminar este partido?")) return;
    try { await api(`/api/admin/matches/${button.dataset.delete}`, { method: "DELETE" }); await loadMatches(); }
    catch (err) { alert(err.message); }
  }));
}
matchForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(matchForm));
  data.matchNumber = Number(data.matchNumber);
  matchMessage.textContent = "Guardando…";
  try {
    await api("/api/admin/matches", { method: "POST", body: JSON.stringify(data) });
    matchMessage.textContent = "Partido guardado y publicado.";
    await loadMatches();
  } catch (err) { matchMessage.textContent = err.message; }
});
document.querySelector("#logout").addEventListener("click", async () => {
  await api("/auth/logout", { method: "POST", body: "{}" });
  location.href = "/";
});
boot();

