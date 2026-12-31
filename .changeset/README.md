# Changesets

Este directorio contiene los archivos de changesets para gestionar versiones y changelogs.

## Cómo usar

### 1. Crear un changeset

Cuando hagas cambios que deban reflejarse en una nueva versión:

```bash
pnpm changeset
```

Esto te guiará por un proceso interactivo donde:

- Seleccionas qué tipo de cambio es (major, minor, patch)
- Describes el cambio

Se creará un archivo markdown en `.changeset/` con un nombre aleatorio.

### 2. Actualizar versiones

Cuando estés listo para crear una nueva versión:

```bash
pnpm version-packages
```

Esto:

- Actualiza la versión en cada `package.json`
- Actualiza o crea cada `CHANGELOG.md`
- Elimina los archivos de changeset consumidos
- Regenera el userscript, que lleva la versión dentro

### 3. Publicar

Confirma los cambios en `main` y, con el CI en verde, sube el tag:

```bash
git commit -am "chore: release vX.Y.Z" && git push origin main
git tag vX.Y.Z && git push origin vX.Y.Z
```

El tag lanza `.github/workflows/release.yml`, que compila y publica la versión en
GitHub, en el VS Code Marketplace y en Firefox Add-ons.

## Tipos de cambios

- **patch** (0.0.X): Correcciones de bugs, cambios menores
- **minor** (0.X.0): Nuevas características, cambios compatibles
- **major** (X.0.0): Cambios que rompen compatibilidad
