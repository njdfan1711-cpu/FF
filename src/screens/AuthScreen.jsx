import { useState } from 'react'
import { supabase } from '../lib/supabase'
import { ActionStatus, Button, Card, Field, Notice, TextInput, useAction } from '../ui'

export default function AuthScreen() {
  const [mode, setMode] = useState('signin')
  const [displayName, setDisplayName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [info, setInfo] = useState('')
  const act = useAction()

  const submit = (e) => {
    e.preventDefault()
    setInfo('')
    act.run(async () => {
      if (mode === 'signin') {
        const { error } = await supabase.auth.signInWithPassword({ email, password })
        if (error) throw error
      } else {
        if (!displayName.trim()) throw new Error('Enter the name your friends will see.')
        const { data, error } = await supabase.auth.signUp({
          email,
          password,
          options: { data: { display_name: displayName.trim() } },
        })
        if (error) throw error
        if (!data.session) setInfo('Account created. Check your email for a confirmation link, then sign in here.')
      }
    }, '')
  }

  return (
    <div className="mx-auto flex min-h-screen max-w-md flex-col justify-center p-4">
      <h1 className="mb-1 font-display text-3xl font-medium tracking-wide text-ink">Unlocked</h1>
      <p className="mb-5 text-sm text-muted">Free NFL Survivor pools and full fantasy football leagues.</p>
      <Card>
        <form onSubmit={submit} className="space-y-4">
          {mode === 'register' && (
            <Field label="Display name" hint="What your league mates will see">
              <TextInput value={displayName} onChange={(e) => setDisplayName(e.target.value)} autoComplete="nickname" />
            </Field>
          )}
          <Field label="Email">
            <TextInput type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
          </Field>
          <Field label="Password" hint={mode === 'register' ? 'At least 6 characters' : undefined}>
            <TextInput
              type="password" required minLength={6} value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
            />
          </Field>
          <ActionStatus error={act.error} />
          <Notice tone="success">{info}</Notice>
          <Button type="submit" disabled={act.busy} className="w-full">
            {act.busy ? 'Working…' : mode === 'signin' ? 'Sign in' : 'Create account'}
          </Button>
        </form>
        <div className="mt-4 text-center text-sm text-muted">
          {mode === 'signin' ? 'New here?' : 'Already have an account?'}{' '}
          <button
            type="button"
            className="font-medium text-brand hover:underline"
            onClick={() => { act.setError(''); setInfo(''); setMode(mode === 'signin' ? 'register' : 'signin') }}
          >
            {mode === 'signin' ? 'Create an account' : 'Sign in'}
          </button>
        </div>
      </Card>
      {mode === 'register' && (
        <p className="mt-3 text-center text-xs text-muted">
          If Supabase asks you to confirm your email, click the link it sends, then sign in here.
        </p>
      )}
    </div>
  )
}
