import { describe, expect, it } from 'vitest'
import { sddlGrantsInheritableUsersModify, usersModifyIcaclsArgs } from '../kernel/sharedAcl.ts'

describe('usersModifyIcaclsArgs', () => {
  it('grants inheritable modify on the folder only, without walking the tree', () => {
    expect(usersModifyIcaclsArgs('C:\\shared')).toEqual([
      'C:\\shared',
      '/grant',
      '*S-1-5-32-545:(OI)(CI)M',
      '/C',
    ])
  })
})

describe('sddlGrantsInheritableUsersModify', () => {
  it('accepts the DACL the installer sets on the shared folder', () => {
    expect(
      sddlGrantsInheritableUsersModify(
        'D:PAI(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)(A;OICI;0x1301bf;;;BU)',
      ),
    ).toBe(true)
  })

  it('accepts the grant inherited by the resources folder', () => {
    expect(
      sddlGrantsInheritableUsersModify(
        'D:AI(A;OICIID;FA;;;BA)(A;OICIID;FA;;;SY)(A;OICIID;0x1301bf;;;BU)',
      ),
    ).toBe(true)
  })

  it('accepts full control and the numeric Users SID', () => {
    expect(sddlGrantsInheritableUsersModify('D:(A;OICI;FA;;;S-1-5-32-545)')).toBe(true)
  })

  it('rejects read-only, non-inheritable, deny and other-account ACEs', () => {
    expect(sddlGrantsInheritableUsersModify('D:(A;OICIID;0x1200a9;;;BU)')).toBe(false)
    expect(sddlGrantsInheritableUsersModify('D:(A;;0x1301bf;;;BU)')).toBe(false)
    expect(sddlGrantsInheritableUsersModify('D:(A;CI;0x1301bf;;;BU)')).toBe(false)
    expect(sddlGrantsInheritableUsersModify('D:(D;OICI;0x1301bf;;;BU)')).toBe(false)
    expect(sddlGrantsInheritableUsersModify('D:(A;OICI;0x1301bf;;;AU)')).toBe(false)
  })

  it('reads the SDDL line out of an icacls /save record', () => {
    const saved = '\uFEFFresources\r\nD:AI(A;OICIID;0x1301bf;;;BU)\r\n'
    expect(sddlGrantsInheritableUsersModify(saved)).toBe(true)
  })
})
