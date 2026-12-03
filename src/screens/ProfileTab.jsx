import { useRef, useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { ActionStatus, Avatar, Button, Card, Field, Notice, Stack, TextInput, useAction, useLeague } from '../ui'

const MAX_FILE_BYTES = 8 * 1024 * 1024

/** Crops to a centered square and shrinks to 256x256 so uploads stay tiny. */
async function squareJpeg(file, size = 256) {
  const url = URL.createObjectURL(file)
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image()
      i.onload = () => resolve(i)
      i.onerror = () => reject(new Error('That file could not be read as a picture.'))
      i.src = url
    })
    const side = Math.min(img.width, img.height)
    const canvas = document.createElement('canvas')
    canvas.width = size
    canvas.height = size
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, size, size)
    ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size)
    return await new Promise((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not prepare the picture.'))), 'image/jpeg', 0.85))
  } finally {
    URL.revokeObjectURL(url)
  }
}

export default function ProfileTab() {
  const { userId, myTeam, members, reload } = useLeague()
  const me = myTeam?.owner ?? members.find((m) => m.user_id === userId)?.profiles ?? {}
  const [displayName, setDisplayName] = useState(me.display_name ?? '')
  const [teamName, setTeamName] = useState(myTeam?.name ?? '')
  const fileRef = useRef(null)
  const photo = useAction()
  const names = useAction()

  const pick = (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    photo.run(async () => {
      if (!/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error('Choose a JPG, PNG or WebP picture.')
      if (file.size > MAX_FILE_BYTES) throw new Error('That picture is too large. Choose one under 8 MB.')
      const blob = await squareJpeg(file)
      const path = `${userId}/avatar.jpg`
      const up = await supabase.storage.from('avatars').upload(path, blob, { upsert: true, contentType: 'image/jpeg', cacheControl: '3600' })
      if (up.error) throw new Error(up.error.message)
      const { data } = supabase.storage.from('avatars').getPublicUrl(path)
      unwrap(await supabase.from('profiles').update({ avatar_url: `${data.publicUrl}?v=${Date.now()}` }).eq('id', userId))
      await reload()
    }, 'Photo updated')
  }

  const removePhoto = () => photo.run(async () => {
    await supabase.storage.from('avatars').remove([`${userId}/avatar.jpg`])
    unwrap(await supabase.from('profiles').update({ avatar_url: null }).eq('id', userId))
    await reload()
  }, 'Photo removed')

  const saveNames = () => names.run(async () => {
    const dn = displayName.trim()
    const tn = teamName.trim()
    if (!dn) throw new Error('Your name can’t be blank.')
    if (myTeam && (tn.length < 1 || tn.length > 40)) throw new Error('A team name needs 1 to 40 characters.')
    if (dn !== (me.display_name ?? '')) unwrap(await supabase.from('profiles').update({ display_name: dn }).eq('id', userId))
    if (myTeam && tn !== myTeam.name) unwrap(await supabase.rpc('rename_team', { p_team: myTeam.id, p_name: tn }))
    await reload()
  }, 'Saved')

  const dirty = displayName.trim() !== (me.display_name ?? '') || (myTeam && teamName.trim() !== myTeam.name)

  return (
    <Stack>
      <Card title="Profile photo" subtitle="Shown next to your team around the league. Pictures are cropped to a square.">
        <div className="flex items-center gap-4">
          <Avatar url={me.avatar_url} name={me.display_name ?? ''} size={80} />
          <div className="space-y-2">
            <div className="flex flex-wrap gap-2">
              <Button small disabled={photo.busy} onClick={() => fileRef.current?.click()}>
                {me.avatar_url ? 'Change photo' : 'Upload photo'}
              </Button>
              {me.avatar_url && <Button small variant="ghost" disabled={photo.busy} onClick={removePhoto}>Remove</Button>}
            </div>
            <p className="text-xs text-muted">JPG, PNG or WebP.</p>
          </div>
          <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={pick} aria-label="Choose a profile photo" />
        </div>
        <div className="mt-3"><ActionStatus error={photo.error} done={photo.done} /></div>
      </Card>

      <Card title="Names" subtitle="You can change your team name any time.">
        <div className="space-y-4">
          <Field label="Your name"><TextInput value={displayName} maxLength={40} onChange={(e) => setDisplayName(e.target.value)} /></Field>
          {myTeam ? (
            <Field label="Team name" hint="Up to 40 characters. Everyone in the league sees the new name right away.">
              <TextInput value={teamName} maxLength={40} onChange={(e) => setTeamName(e.target.value)} />
            </Field>
          ) : (
            <Notice tone="warn">You don’t have a team in this league yet.</Notice>
          )}
          <ActionStatus error={names.error} done={names.done} />
          <Button disabled={names.busy || !dirty} onClick={saveNames}>Save</Button>
        </div>
      </Card>
    </Stack>
  )
}
