# Política de seguridad

## Versiones compatibles

Las correcciones de seguridad se aplican a la versión más reciente publicada. Las versiones anteriores pueden dejar de recibir actualizaciones.

## Informar de una vulnerabilidad

No publiques vulnerabilidades en incidencias, debates ni pull requests públicos.

Comunica el problema de forma privada con [este formulario de GitHub](https://github.com/cristiancastineiras/M365CopilotVSCode/security/advisories/new). Sólo lo ven las personas responsables del repositorio.

_English: please report vulnerabilities privately through [this GitHub form](https://github.com/cristiancastineiras/M365CopilotVSCode/security/advisories/new), never in a public issue._

Incluye, cuando sea posible:

- Descripción de la vulnerabilidad.
- Componente y versiones afectadas.
- Pasos para reproducirla.
- Impacto potencial.
- Prueba de concepto sin datos sensibles.
- Mitigaciones o correcciones propuestas.

No incluyas tokens, credenciales, datos personales ni información de terceros.

## Gestión del informe

Las personas responsables del proyecto intentarán:

1. Confirmar la recepción del informe.
2. Evaluar su impacto y reproducibilidad.
3. Preparar una corrección o mitigación.
4. Coordinar la publicación de la solución.
5. Reconocer a la persona informante si lo solicita y resulta apropiado.

Evita divulgar públicamente la vulnerabilidad hasta que exista una corrección o se acuerde una fecha de publicación.

## Comprobar una descarga

Los archivos de cada release se compilan en GitHub Actions a partir del código de este repositorio y, desde la 4.2.1, van firmados con su procedencia. Para comprobar uno:

```bash
gh attestation verify <archivo> --repo cristiancastineiras/M365CopilotVSCode
```

## Uso responsable

No explotes una vulnerabilidad más allá de lo necesario para demostrarla. No accedas, modifiques ni elimines datos ajenos y no interrumpas servicios.
