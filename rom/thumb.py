"""thumb.py — interpretador ARMv4T (Thumb) para executar código da ROM.

Por que isto existe: decompilar a IA do Radical Red para texto legível é caro —
o GCC inlinou as 14 sub-checagens do `ShouldSwitch` e apagou as fronteiras. Mas
não é preciso ENTENDER a IA para usá-la: basta EXECUTAR o código dela. Este
interpretador carrega a ROM, monta um estado de RAM e chama as funções do próprio
jogo. O que elas responderem é, por construção, o que o jogo responderia.

Escopo: Thumb-1 completo (o conjunto que o GCC emite para ARMv4T). Medido na
região de IA da ROM: 54 formas distintas de instrução. Modo ARM **não** é
suportado — se o código desviar para lá, levanta erro em vez de dar resposta
errada em silêncio.

Princípio de projeto que vale mais que a velocidade: **nada falha em silêncio.**
Leitura de endereço não mapeado devolve 0 **e fica registrada** em `lidos_vazios`,
porque o modo de falha perigoso aqui não é estourar — é a função rodar com estado
incompleto e devolver uma decisão plausível e errada.
"""
from __future__ import annotations

from pathlib import Path

ROM_PADRAO = Path(__file__).resolve().parent.parent.parent / "rom.gba"
M32 = 0xFFFFFFFF


class ErroCpu(Exception):
    pass


class ErroNull(ErroCpu):
    """Dereferência de ponteiro nulo, com a PROCEDÊNCIA do ponteiro.

    `origem` é o endereço de memória de onde o ponteiro nulo foi carregado — ou
    seja, exatamente o global (ou campo de struct) que falta inicializar. É isso
    que permite montar o grafo de structs de batalha automaticamente, em vez de
    caçar um ponteiro por execução na mão.
    """

    def __init__(self, endereco: int, origem, pc: int):
        self.endereco = endereco
        self.origem = origem
        self.pc = pc
        onde = f"carregado de 0x{origem:08X}" if origem is not None else "procedência desconhecida"
        super().__init__(f"deref nulo em 0x{endereco:08X} (pc 0x{pc:08X}, {onde})")


def s32(v: int) -> int:
    v &= M32
    return v - 0x100000000 if v & 0x80000000 else v


class Memoria:
    """ROM mapeada em 0x08000000; regiões de RAM criadas por `mapear`."""

    def __init__(self, rom: bytes):
        self.rom = rom
        self.regioes: list[tuple[int, int, bytearray]] = []
        self.lidos_vazios: dict[int, int] = {}
        self.escritos_vazios: dict[int, int] = {}
        # Qualquer acesso abaixo de 0x1000 é dereferência de ponteiro NULO: um
        # global de ponteiro que não foi inicializado. Com isso ligado, o erro
        # aponta o ponteiro que falta em vez de devolver 0 e deixar a função
        # produzir uma decisão plausível e errada — foi o que aconteceu na
        # primeira chamada da IA, que rodou 1853 instruções e "escolheu" o golpe
        # 0 lendo de 0x00000004.
        self.erro_em_null = True

    def mapear(self, base: int, tamanho: int) -> bytearray:
        buf = bytearray(tamanho)
        self.regioes.append((base, base + tamanho, buf))
        return buf

    def _achar(self, end: int):
        for base, fim, buf in self.regioes:
            if base <= end < fim:
                return buf, end - base
        return None, 0

    def ler(self, end: int, n: int) -> int:
        end &= M32
        if 0x08000000 <= end < 0x08000000 + len(self.rom):
            o = end - 0x08000000
            return int.from_bytes(self.rom[o:o + n], "little")
        buf, o = self._achar(end)
        if buf is None:
            self.lidos_vazios[end] = self.lidos_vazios.get(end, 0) + 1
            return 0
        return int.from_bytes(buf[o:o + n], "little")

    def escrever(self, end: int, n: int, v: int) -> None:
        end &= M32
        buf, o = self._achar(end)
        if buf is None:
            self.escritos_vazios[end] = self.escritos_vazios.get(end, 0) + 1
            return
        buf[o:o + n] = (v & ((1 << (8 * n)) - 1)).to_bytes(n, "little")


class Cpu:
    """Estado e execução. `r` tem 16 registradores; r13=sp, r14=lr, r15=pc."""

    FIM = 0x0F000000          # sentinela: LR aponta para cá; chegar nela encerra

    def __init__(self, mem: Memoria):
        self.mem = mem
        self.r = [0] * 16
        # origem[i] = endereço de memória de onde r[i] foi carregado (ou None).
        # Barato de manter e é o que transforma "deref nulo" em "falta preencher
        # o ponteiro em 0xXXXXXXXX".
        self.origem: list = [None] * 16
        self.n = self.z = self.c = self.v = False
        self.ciclos = 0
        self.rastro: list[int] = []
        self.guardar_rastro = False

    # ---------------- utilidades ----------------

    def set_r(self, i: int, v: int) -> None:
        self.r[i] = v & M32
        self.origem[i] = None

    def _propagar(self, rd: int, *fontes: int) -> None:
        """Mantém a procedência através de aritmética de ponteiro.

        O padrão no código compilado é `ptr = *(global); x = *(ptr + banco + off)`,
        e o `adds` intermediário apagava a procedência — foi o que fez o primeiro
        deref nulo da IA aparecer como "procedência desconhecida". Somar um índice
        a um ponteiro não deixa de ser aquele ponteiro, então a origem sobrevive.

        Heurística, não prova: se propagar errado, o pior que acontece é o laço de
        resolução sugerir um endereço ruim — e ele detecta isso, porque recusa
        alocar duas vezes no mesmo lugar.
        """
        for f in fontes:
            if self.origem[f] is not None:
                self.origem[rd] = self.origem[f]
                return

    def _carregar(self, rd: int, end: int, n: int, rb: int) -> None:
        """LDR com checagem de nulo e registro de procedência."""
        if self.mem.erro_em_null and end < 0x1000:
            raise ErroNull(end, self.origem[rb], self.r[15])
        self.r[rd] = self.mem.ler(end, n) & M32
        self.origem[rd] = end if n == 4 else None

    def _guardar(self, end: int, n: int, v: int, rb: int) -> None:
        if self.mem.erro_em_null and end < 0x1000:
            raise ErroNull(end, self.origem[rb], self.r[15])
        self.mem.escrever(end, n, v)

    def _nz(self, v: int) -> int:
        v &= M32
        self.n = bool(v & 0x80000000)
        self.z = v == 0
        return v

    def _add(self, a: int, b: int, carry: int = 0) -> int:
        r = (a & M32) + (b & M32) + carry
        self.c = r > M32
        r32 = r & M32
        sa, sb, sr = s32(a), s32(b), s32(r32)
        self.v = (sa >= 0) == (sb >= 0) and (sr >= 0) != (sa >= 0)
        return self._nz(r32)

    def _sub(self, a: int, b: int, borrow: int = 1) -> int:
        return self._add(a, (~b) & M32, borrow)

    # ---------------- execução ----------------

    def chamar(self, endereco: int, args=(), limite: int = 2_000_000, pilha=()) -> int:
        """Chama uma função Thumb com a ABI do ARM e devolve r0.

        Os quatro primeiros argumentos vão em r0..r3; do quinto em diante vão na
        PILHA, em [sp], [sp+4], ... — é a convenção AAPCS. O
        `CalcFinalAIMoveDamage` precisa disso: ele tem cinco parâmetros e lê o
        quinto (`struct DamageCalc*`, que aceita NULL) de [sp,#0x30] depois de
        empilhar 5 registradores e abrir 0x1C de quadro, o que dá exatamente o sp
        de entrada.
        """
        for i, a in enumerate(args[:4]):
            self.set_r(i, a)
        if pilha:
            base = self.r[13] - 4 * len(pilha)
            base &= ~3
            for k, v in enumerate(pilha):
                self.mem.escrever(base + 4 * k, 4, v)
            self.set_r(13, base)
        self.set_r(14, self.FIM)
        self.set_r(15, endereco & ~1)
        self.ciclos = 0
        while True:
            pc = self.r[15]
            if pc == (self.FIM & ~1) or pc == self.FIM:
                return self.r[0]
            self.passo()
            self.ciclos += 1
            if self.ciclos > limite:
                raise ErroCpu(f"limite de {limite} instruções em 0x{pc:08X}")

    def passo(self) -> None:
        pc = self.r[15]
        if self.guardar_rastro:
            self.rastro.append(pc)
        op = self.mem.ler(pc, 2)
        self.r[15] = (pc + 2) & M32
        self._exec(op, pc)

    # ---------------- decodificação ----------------

    def _exec(self, op: int, pc: int) -> None:
        t = op >> 12
        r, setr = self.r, self.set_r

        # 000 — shift por imediato / add-sub registrador
        if op < 0x1800:
            tipo = (op >> 11) & 3
            imm = (op >> 6) & 0x1F
            rs, rd = (op >> 3) & 7, op & 7
            v = r[rs]
            if tipo == 0:                                   # LSL
                if imm:
                    self.c = bool((v >> (32 - imm)) & 1)
                    v = (v << imm) & M32
            elif tipo == 1:                                 # LSR
                imm = imm or 32
                self.c = bool((v >> (imm - 1)) & 1) if imm <= 32 else False
                v = (v >> imm) & M32 if imm < 32 else 0
            else:                                           # ASR
                imm = imm or 32
                sv = s32(v)
                self.c = bool((sv >> min(imm - 1, 31)) & 1)
                v = (sv >> imm) & M32 if imm < 32 else (M32 if sv < 0 else 0)
            setr(rd, self._nz(v))
            return

        if op < 0x2000:                                     # ADD/SUB reg ou imm3
            rd, rs = op & 7, (op >> 3) & 7
            imediato = bool(op & 0x0400)
            rn = (op >> 6) & 7
            b = rn if imediato else r[rn]
            orig = self.origem[rs], (None if imediato else self.origem[rn])
            setr(rd, self._sub(r[rs], b) if op & 0x0200 else self._add(r[rs], b))
            if orig[0] is not None:
                self.origem[rd] = orig[0]
            elif orig[1] is not None:
                self.origem[rd] = orig[1]
            return

        if op < 0x4000:                                     # MOV/CMP/ADD/SUB imm8
            rd, imm = (op >> 8) & 7, op & 0xFF
            sub = (op >> 11) & 3
            if sub == 0:
                setr(rd, self._nz(imm))
            elif sub == 1:
                self._sub(r[rd], imm)
            else:
                anterior = self.origem[rd]
                setr(rd, self._add(r[rd], imm) if sub == 2 else self._sub(r[rd], imm))
                if anterior is not None:
                    self.origem[rd] = anterior
            return

        if op < 0x4400:                                     # ALU
            o = (op >> 6) & 0xF
            rd, rs = op & 7, (op >> 3) & 7
            a, b = r[rd], r[rs]
            if o == 0x0:   setr(rd, self._nz(a & b))                    # AND
            elif o == 0x1: setr(rd, self._nz(a ^ b))                    # EOR
            elif o == 0x2:                                             # LSL
                sh = b & 0xFF
                if sh:
                    self.c = bool((a >> (32 - sh)) & 1) if sh <= 32 else False
                    a = (a << sh) & M32 if sh < 32 else 0
                setr(rd, self._nz(a))
            elif o == 0x3:                                             # LSR
                sh = b & 0xFF
                if sh:
                    self.c = bool((a >> (sh - 1)) & 1) if sh <= 32 else False
                    a = (a >> sh) & M32 if sh < 32 else 0
                setr(rd, self._nz(a))
            elif o == 0x4:                                             # ASR
                sh = b & 0xFF
                if sh:
                    sa = s32(a)
                    self.c = bool((sa >> min(sh - 1, 31)) & 1)
                    a = (sa >> sh) & M32 if sh < 32 else (M32 if sa < 0 else 0)
                setr(rd, self._nz(a))
            elif o == 0x5: setr(rd, self._add(a, b, 1 if self.c else 0))  # ADC
            elif o == 0x6: setr(rd, self._sub(a, b, 1 if self.c else 0))  # SBC
            elif o == 0x7:                                             # ROR
                sh = b & 0xFF
                if sh:
                    sh &= 31
                    if sh:
                        self.c = bool((a >> (sh - 1)) & 1)
                        a = ((a >> sh) | (a << (32 - sh))) & M32
                    else:
                        self.c = bool(a & 0x80000000)
                setr(rd, self._nz(a))
            elif o == 0x8: self._nz(a & b)                              # TST
            elif o == 0x9: setr(rd, self._sub(0, b))                    # NEG
            elif o == 0xA: self._sub(a, b)                              # CMP
            elif o == 0xB: self._add(a, b)                              # CMN
            elif o == 0xC: setr(rd, self._nz(a | b))                    # ORR
            elif o == 0xD: setr(rd, self._nz((a * b) & M32))            # MUL
            elif o == 0xE: setr(rd, self._nz(a & (~b & M32)))           # BIC
            else:          setr(rd, self._nz(~b & M32))                 # MVN
            return

        if op < 0x4800:                                     # Hi reg / BX
            o = (op >> 8) & 3
            rd = (op & 7) | ((op >> 4) & 8)
            rs = (op >> 3) & 0xF
            b = r[rs] if rs != 15 else (pc + 4) & ~1
            # Escrever em PC exige cuidado dobrado: o operando PC vale pc+4 (e não
            # o pc+2 que já está no registrador, porque eu avanço antes de
            # executar), e o destino tem de ter o bit 0 limpo. Um ponteiro Thumb
            # carrega esse bit ligado, então `mov pc, r3` sem máscara deixa o PC
            # ÍMPAR — foi exatamente o que estourou com "BL malformado em
            # 0x0900048F", um endereço impossível, na rotina de divisão da ROM.
            if o == 0:                                      # ADD (sem flags)
                base = ((pc + 4) & ~1) if rd == 15 else r[rd]
                v = (base + b) & M32
                if rd == 15:
                    self.r[15] = v & ~1
                else:
                    orig = self.origem[rd], (self.origem[rs] if rs < 16 else None)
                    setr(rd, v)
                    self._propagar(rd, *[i for i, x in ((rd, orig[0]), (rs, orig[1])) if x is not None])
                    if orig[0] is not None:
                        self.origem[rd] = orig[0]
                    elif orig[1] is not None:
                        self.origem[rd] = orig[1]
            elif o == 1:
                self._sub(r[rd], b)                         # CMP
            elif o == 2:                                    # MOV (sem flags)
                if rd == 15:
                    self.r[15] = b & ~1
                else:
                    orig = self.origem[rs] if rs < 16 else None
                    setr(rd, b)
                    self.origem[rd] = orig
            else:                                           # BX
                if not (b & 1):
                    raise ErroCpu(f"desvio para modo ARM 0x{b:08X} em 0x{pc:08X} "
                                  f"— não suportado")
                self.r[15] = b & ~1
            return

        if op < 0x5000:                                     # LDR Rd,[PC,#imm]
            rd, imm = (op >> 8) & 7, (op & 0xFF) * 4
            self._carregar(rd, ((pc + 4) & ~3) + imm, 4, 15)
            return

        if op < 0x6000:                                     # load/store reg offset
            rd, rb, ro = op & 7, (op >> 3) & 7, (op >> 6) & 7
            end = (r[rb] + r[ro]) & M32
            o = (op >> 9) & 7
            if o == 0:   self._guardar(end, 4, r[rd], rb)               # STR
            elif o == 1: self._guardar(end, 2, r[rd], rb)               # STRH
            elif o == 2: self._guardar(end, 1, r[rd], rb)               # STRB
            elif o == 3:                                               # LDRSB
                self._carregar(rd, end, 1, rb)
                setr(rd, (s32(r[rd] << 24) >> 24) & M32)
            elif o == 4: self._carregar(rd, end, 4, rb)                # LDR
            elif o == 5: self._carregar(rd, end, 2, rb)                # LDRH
            elif o == 6: self._carregar(rd, end, 1, rb)                # LDRB
            else:                                                      # LDRSH
                self._carregar(rd, end, 2, rb)
                setr(rd, (s32(r[rd] << 16) >> 16) & M32)
            return

        if op < 0x8000:                                     # load/store imm offset
            rd, rb = op & 7, (op >> 3) & 7
            imm = (op >> 6) & 0x1F
            byte = bool(op & 0x1000)
            carga = bool(op & 0x0800)
            end = (r[rb] + (imm if byte else imm * 4)) & M32
            if carga:
                self._carregar(rd, end, 1 if byte else 4, rb)
            else:
                self._guardar(end, 1 if byte else 4, r[rd], rb)
            return

        if op < 0x9000:                                     # load/store halfword
            rd, rb = op & 7, (op >> 3) & 7
            end = (r[rb] + ((op >> 6) & 0x1F) * 2) & M32
            if op & 0x0800:
                self._carregar(rd, end, 2, rb)
            else:
                self._guardar(end, 2, r[rd], rb)
            return

        if op < 0xA000:                                     # SP-relative
            rd, imm = (op >> 8) & 7, (op & 0xFF) * 4
            end = (r[13] + imm) & M32
            if op & 0x0800:
                setr(rd, self.mem.ler(end, 4))
            else:
                self.mem.escrever(end, 4, r[rd])
            return

        if op < 0xB000:                                     # ADD Rd, PC/SP, #imm
            rd, imm = (op >> 8) & 7, (op & 0xFF) * 4
            base = r[13] if op & 0x0800 else ((pc + 4) & ~3)
            setr(rd, (base + imm) & M32)
            return

        if op < 0xB100:                                     # ADD/SUB SP, #imm
            imm = (op & 0x7F) * 4
            setr(13, (r[13] - imm) if op & 0x80 else (r[13] + imm))
            return

        if 0xB400 <= op < 0xBC00:                           # PUSH
            lista = [i for i in range(8) if op & (1 << i)]
            if op & 0x0100:
                lista.append(14)
            for i in reversed(lista):
                setr(13, (r[13] - 4) & M32)
                self.mem.escrever(r[13], 4, r[i])
            return

        if 0xBC00 <= op < 0xC000:                           # POP
            for i in range(8):
                if op & (1 << i):
                    setr(i, self.mem.ler(r[13], 4))
                    setr(13, (r[13] + 4) & M32)
            if op & 0x0100:
                v = self.mem.ler(r[13], 4)
                setr(13, (r[13] + 4) & M32)
                self.r[15] = v & ~1
            return

        if op < 0xD000:                                     # STMIA/LDMIA
            rb = (op >> 8) & 7
            end = r[rb]
            carga = bool(op & 0x0800)
            for i in range(8):
                if op & (1 << i):
                    if carga:
                        setr(i, self.mem.ler(end, 4))
                    else:
                        self.mem.escrever(end, 4, r[i])
                    end = (end + 4) & M32
            setr(rb, end)
            return

        if op < 0xE000:                                     # desvio condicional
            cond = (op >> 8) & 0xF
            if cond == 0xF:
                raise ErroCpu(f"SWI em 0x{pc:08X} — não suportado")
            off = op & 0xFF
            if off >= 0x80:
                off -= 0x100
            if self._cond(cond):
                self.r[15] = (pc + 4 + off * 2) & M32
            return

        if op < 0xE800:                                     # B incondicional
            off = op & 0x7FF
            if off >= 0x400:
                off -= 0x800
            self.r[15] = (pc + 4 + off * 2) & M32
            return

        if op >= 0xF000:                                    # BL (par de halfwords)
            alto = op & 0x7FF
            baixo = self.mem.ler(self.r[15], 2)
            self.r[15] = (self.r[15] + 2) & M32
            if (baixo & 0xF800) != 0xF800:
                raise ErroCpu(f"BL malformado em 0x{pc:08X}")
            off = (alto << 12) | ((baixo & 0x7FF) << 1)
            if off & 0x400000:
                off -= 0x800000
            setr(14, (pc + 4) | 1)
            self.r[15] = (pc + 4 + off) & M32
            return

        raise ErroCpu(f"instrução não suportada 0x{op:04X} em 0x{pc:08X}")

    def _cond(self, c: int) -> bool:
        n, z, cc, v = self.n, self.z, self.c, self.v
        return (z, not z, cc, not cc, n, not n, v, not v,
                cc and not z, (not cc) or z, n == v, n != v,
                (not z) and n == v, z or n != v, True, False)[c]


def carregar_rom(caminho=None) -> Memoria:
    dados = Path(caminho or ROM_PADRAO).read_bytes()
    return Memoria(dados)
