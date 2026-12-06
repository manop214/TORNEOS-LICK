
const express = require("express");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

// Configuración
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Archivos públicos
app.use(express.static(path.join(__dirname, "public")));

// Ruta de comprobación
app.get("/api/health", (req, res) => {
  res.json({
    status: "online",
    name: "Tournament Hunter"
  });
});

// Iniciar servidor
app.listen(PORT, "0.0.0.0", () => {
  console.log(`Tournament Hunter funcionando en el puerto ${PORT}`);
});


