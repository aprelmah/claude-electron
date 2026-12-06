---
name: bug-backup-nas-smb-sin-hardlinks-y-rc-falso
description: "El backup copiada-naa llevaba meses haciendo copias completas (hardlinks imposibles por SMB) y daba por buenos los fallos de rsync (ERR trap pisaba PIPESTATUS). Resuelto pasando a SSH el 2026-12-05."
metadata:
  type: project
---

# Backup NAS: copias completas por SMB y fallos de rsync reportados como OK (2026-12-05)

## Síntomas

- Luismi veía huecos en `snapshots/` desde octubre. Recuento real (60 días): ~28 días sin copia y
  8 carpetas incompletas (menos carpetas de primer nivel que LUISMI).
- Cada noche ~1 h 35 min aunque rsync dijera «0 archivos transferidos».
- 72 GB para 27 snapshots de ~3,7 GB: no había deduplicación.
- El 2026-11-29, 2026-11-30 y 2026-12-04 rsync murió por timeout (code 30) y el log dijo
  «rsync OK» y Telegram «✅ OK».

## Causas (todas verificadas)

1. **Hardlinks imposibles por SMB.** `--link-dest` sobre el share montado (`mount_smbfs`) no enlaza:
   rsync acaba duplicando cada archivo dentro del NAS pasando por el Mac (lee y reescribe 3,7 GB por
   SMB). Sin ningún error en el log. Prueba definitiva dentro del NAS por SSH: el mismo archivo en
   3 snapshots tenía `nlink=1` e inodos distintos; un `ln` local en el mismo disco sí daba `nlink=2`.
   (Ver los inodos por SMB no sirve: Samba devuelve números sintéticos.)
2. **rc falso.** `rsync ... | tee ...; RSYNC_RC=${PIPESTATUS[0]}` con `set -E` y `trap ... ERR`: al
   fallar el pipeline salta el trap, cuyo `log` (printf) **sobrescribe `PIPESTATUS`** antes de la
   línea siguiente → siempre 0.
3. **Mac dormido.** Sin wake programado, launchd lanzaba el job en DarkWakes de ~60 s sin red: los
   15 min de `wait_for_nas` se agotaban (el contador avanza en cada despertar) y además el Mac se
   dormía a mitad de rsync (de ahí los timeouts de 2 h).
4. Las purgas (`rm -rf` de 20.000 archivos por SMB) y el `du` final costaban ~30 min cada uno.

## Arreglo

Rediseño V3 por SSH — ver `project_backup_nas_v2.md` § V3. rc capturado con
`rsync ... >"$OUT" 2>&1 || RSYNC_RC=$?` (sin pipeline, el trap no lo pisa), `caffeinate -i -s -w $$`,
copia en `.incomplete` + renombrado solo si OK.

## Verificación

- Ejecución completa: ~45 s, Telegram «OK» con datos correctos.
- Snapshot de prueba `1999-01-01` con `--link-dest` al del día: 0 archivos transferidos, espacio
  libre del NAS idéntico antes/después (146,4G), borrado con `purge 2000-01-01`.
- El primer intento falló (rc 12, `change_dir "/root/rsync"`) y el script nuevo lo reportó como
  FALLO por Telegram: el bug del rc falso quedó comprobado en real.

## Lecciones

- El primer snapshot por SSH (2026-12-05) NO quedó enlazado aunque solo viajaron 56 MB: con
  `--link-dest` contra copias hechas por SMB los permisos no coinciden y rsync copia en local desde
  la base. Se enlaza a partir del siguiente.
- Restringí la llave (`command=`) antes de probar el camino rsync completo y me quedé sin poder
  corregir el filtro: hizo falta la contraseña de Luismi. **Probar el camino entero antes de cerrarse
  el propio acceso.**
