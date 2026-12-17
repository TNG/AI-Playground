import { describe, expect, it } from 'vitest'
import { windowsSafeFileName } from '@/lib/fileName'

describe('windowsSafeFileName', () => {
  it('keeps non-ASCII letters', () => {
    expect(windowsSafeFileName('Größe Café 日本語')).toBe('Größe Café 日本語')
  })

  it('replaces only what Windows forbids', () => {
    expect(windowsSafeFileName('a<b>c:d"e/f\\g|h?i*j')).toBe('a_b_c_d_e_f_g_h_i_j')
    expect(windowsSafeFileName('trailing. . ')).toBe('trailing')
    expect(windowsSafeFileName('ctrl\u0007x')).toBe('ctrl_x')
  })

  it('escapes the reserved device names, with or without an extension', () => {
    expect(windowsSafeFileName('CON')).toBe('_CON')
    expect(windowsSafeFileName('nul')).toBe('_nul')
    expect(windowsSafeFileName('COM1')).toBe('_COM1')
    expect(windowsSafeFileName('companion')).toBe('companion')
  })
})
