import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import App from '../../../client/src/App'
import { saveToken } from '../../../client/src/utils/auth'

const roleClaim = 'http://schemas.microsoft.com/ws/2008/06/identity/claims/role'

// An unsigned token is enough here: the client only reads the role from it, the API is mocked.
function managerToken(): string {
  const encode = (value: object) => btoa(JSON.stringify(value)).replace(/=+$/, '')
  return `${encode({ alg: 'none' })}.${encode({ [roleClaim]: 'Manager' })}.signature`
}

const materials = [
  { id: 1, name: 'Dažai balti', unit: 'l', price: 6.5 },
  { id: 2, name: 'Gruntas', unit: 'l', price: 4.2 },
]

let fetchMock: ReturnType<typeof vi.fn>

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
})

function deleteCalls() {
  return fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'DELETE')
}

async function openDeleteDialog() {
  saveToken(managerToken())
  fetchMock = vi.fn(async (path: string, init?: RequestInit) =>
    init?.method === 'DELETE'
      ? new Response(null, { status: 204 })
      : Response.json(path.startsWith('/api/materials') ? materials : []),
  )
  vi.stubGlobal('fetch', fetchMock)
  render(
    <MemoryRouter initialEntries={['/materials']}>
      <App />
    </MemoryRouter>,
  )
  const row = (await screen.findByText('Gruntas')).closest('tr')!
  await userEvent.click(within(row).getByRole('button', { name: 'Ištrinti' }))
  return screen.getByRole('alertdialog')
}

test('deleting a material asks for confirmation naming the material', async () => {
  const dialog = await openDeleteDialog()

  expect(within(dialog).getByText('Ištrinti medžiagą?')).toBeTruthy()
  expect(within(dialog).getByText('Medžiaga „Gruntas“ (l) bus ištrinta iš katalogo.')).toBeTruthy()
  expect(deleteCalls()).toHaveLength(0)
})

test('cancelling the confirmation keeps the material', async () => {
  const dialog = await openDeleteDialog()

  await userEvent.click(within(dialog).getByRole('button', { name: 'Atšaukti' }))

  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(deleteCalls()).toHaveLength(0)
  expect(screen.getByText('Gruntas')).toBeTruthy()
})

test('confirming deletes the material', async () => {
  const dialog = await openDeleteDialog()

  await userEvent.click(within(dialog).getByRole('button', { name: 'Ištrinti' }))

  expect(deleteCalls().map(([path]) => path)).toEqual(['/api/materials/2'])
  expect(screen.queryByText('Gruntas')).toBeNull()
  expect(screen.getByText('Dažai balti')).toBeTruthy()
})
