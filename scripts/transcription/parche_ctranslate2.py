#!/usr/bin/env python3
"""Quita el flag PF_X del segmento PT_GNU_STACK de libctranslate2 (solo stdlib, sin patchelf).

Motivo: el wheel de ctranslate2 4.4.0 marca la pila como ejecutable; glibc reciente se niega a
cargarlo ("cannot enable executable stack"). El parche copia el .so a un temporal, cambia el bit
en la cabecera de programa y reemplaza el original. Es idempotente: si ya está limpio, no toca nada.

Uso: parche_ctranslate2.py <directorio con libctranslate2*.so*>
"""

import glob
import os
import shutil
import struct
import sys
import tempfile

PT_GNU_STACK = 0x6474E551
PF_X = 0x1


def _parse_program_headers(buf: bytes):
    """Devuelve [(offset_del_p_flags, p_type)] para un ELF de 64 bits little-endian."""
    if buf[:4] != b"\x7fELF":
        raise ValueError("no es un ELF")
    if buf[4] != 2 or buf[5] != 1:
        raise ValueError("solo se soporta ELF64 little-endian")
    (e_phoff,) = struct.unpack_from("<Q", buf, 0x20)
    e_phentsize, e_phnum = struct.unpack_from("<HH", buf, 0x36)
    out = []
    for i in range(e_phnum):
        base = e_phoff + i * e_phentsize
        (p_type,) = struct.unpack_from("<I", buf, base)
        # Elf64_Phdr: p_type(4) p_flags(4) ... -> p_flags está en base+4
        out.append((base + 4, p_type))
    return out


def parchear(ruta: str) -> bool:
    """Devuelve True si modificó el fichero, False si ya estaba limpio."""
    with open(ruta, "rb") as f:
        buf = bytearray(f.read())
    cambios = 0
    for off_flags, p_type in _parse_program_headers(bytes(buf)):
        if p_type != PT_GNU_STACK:
            continue
        (flags,) = struct.unpack_from("<I", buf, off_flags)
        if flags & PF_X:
            struct.pack_into("<I", buf, off_flags, flags & ~PF_X)
            cambios += 1
    if cambios == 0:
        return False
    # Copia a temporal en el mismo directorio y reemplazo atómico, para no dejar un .so a medias.
    directorio = os.path.dirname(ruta)
    fd, tmp = tempfile.mkstemp(dir=directorio, prefix=".parche-", suffix=".tmp")
    with os.fdopen(fd, "wb") as f:
        f.write(bytes(buf))
    shutil.copymode(ruta, tmp)
    os.replace(tmp, ruta)
    return True


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print(__doc__, file=sys.stderr)
        return 2
    objetivos = sorted(glob.glob(os.path.join(argv[1], "libctranslate2*.so*")))
    if not objetivos:
        print(f"parche_ctranslate2: no hay libctranslate2 en {argv[1]}", file=sys.stderr)
        return 1
    for ruta in objetivos:
        estado = "parcheada" if parchear(ruta) else "ya estaba limpia"
        print(f"parche_ctranslate2: {os.path.basename(ruta)}: {estado}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
