import { createServer } from "vite";

const server = await createServer({
  server: { middlewareMode: true },
  appType: "custom",
});

try {
  for (const file of ["/src/main.jsx", "/src/pages/Settings.jsx"]) {
    const result = await server.transformRequest(file);
    if (!result) throw new Error(`Vite returned no transform for ${file}`);
    console.log(`${file}: ${result.code.length} transformed bytes`);
  }
} finally {
  await server.close();
}
