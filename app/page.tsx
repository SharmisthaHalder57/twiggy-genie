'use client';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';

type Item = { kind: 'user' | 'bot'; text: string } | { kind: 'tool'; name: string; args: unknown; result?: unknown; ok?: boolean };

async function api(url: string, method = 'GET', body?: unknown) {
  const res = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json();
  if (!res.ok) throw new Error(data.message ?? 'Request failed');
  return data;
}

export default function Page() {
  const [user, setUser] = useState<any>(undefined);
  const load = useCallback(() => api('/api/auth').then((d) => setUser(d.user)).catch(() => setUser(null)), []);
  useEffect(() => { load(); }, [load]);
  if (user === undefined) return <div className="auth">Loading…</div>;
  return user ? <Genie user={user} reload={load} /> : <Auth onDone={load} />;
}

function profileFrom(f: FormData) {
  return {
    city: String(f.get('city')), address: String(f.get('address')), diet: String(f.get('diet')),
    budget: Number(f.get('budget')), allergens: String(f.get('allergens')).split(',').map((s) => s.trim()).filter(Boolean),
  };
}

function ProfileFields({ user }: { user?: any }) {
  return (
    <>
      <select name="city" defaultValue={user?.city ?? 'Bengaluru'}>
        {[...new Set([user?.city, 'Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'].filter(Boolean))].map((c) => <option key={c}>{c}</option>)}
      </select>
      <input name="address" placeholder="Delivery address" defaultValue={user?.address} />
      <select name="diet" defaultValue={user?.diet ?? 'veg'}>
        <option value="veg">Vegetarian</option><option value="jain">Jain</option>
        <option value="eggetarian">Eggetarian</option><option value="nonveg">Non-veg</option>
      </select>
      <input name="allergens" placeholder="Allergens, comma separated" defaultValue={user?.allergens?.join(', ')} />
      <input name="budget" type="number" min="1" placeholder="Default budget ₹" defaultValue={user?.budget ?? 500} required />
    </>
  );
}

function Auth({ onDone }: { onDone: () => void }) {
  const [signup, setSignup] = useState(true);
  const [error, setError] = useState('');
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    try {
      await api('/api/auth', 'POST', { action: signup ? 'signup' : 'login', email: f.get('email'), password: f.get('password'), ...(signup && { profile: profileFrom(f) }) });
      onDone();
    } catch (err) { setError((err as Error).message); }
  }
  return (
    <form className="auth" onSubmit={submit}>
      <h1>Twiggy Genie</h1>
      <input name="email" type="email" placeholder="Email" required />
      <input name="password" type="password" placeholder="Password (8+ characters)" minLength={8} required />
      {signup && <ProfileFields />}
      <button className="primary">{signup ? 'Create account' : 'Log in'}</button>
      <button type="button" onClick={() => setSignup(!signup)}>{signup ? 'I have an account' : 'Create an account'}</button>
      <p className="warn">{error}</p>
    </form>
  );
}

function Genie({ user, reload }: { user: any; reload: () => void }) {
  const [items, setItems] = useState<Item[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [cart, setCart] = useState<any>(null);
  const [token, setToken] = useState('');
  const [order, setOrder] = useState<any>(null);
  const [speak, setSpeak] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const tracker = useRef<EventSource | null>(null);

  const refreshCart = useCallback(() => api('/api/cart').then(setCart).catch(() => {}), []);
  useEffect(() => { refreshCart(); return () => tracker.current?.close(); }, [refreshCart]);
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); }, [items]);

  function track(id: string) {
    tracker.current?.close();
    const es = new EventSource(`/api/orders/${id}/stream`);
    tracker.current = es;
    es.onmessage = (m) => {
      const o = JSON.parse(m.data);
      setOrder(o);
      setItems((all) => [...all, { kind: 'bot', text: `Order ${o.order_id}: ${o.status.replaceAll('_', ' ')}` }]);
      if (o.status === 'DELIVERED' || o.status === 'CANCELLED') es.close();
    };
  }

  async function send(text: string) {
    if (!text.trim() || busy) return;
    setBusy(true);
    setInput('');
    setItems((all) => [...all, { kind: 'user', text }]);
    let reply = '';
    try {
      const res = await fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: text }) });
      if (!res.ok || !res.body) throw new Error((await res.json()).message);
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        const events = buffer.split('\n\n');
        buffer = events.pop()!;
        for (const raw of events) {
          const e = JSON.parse(raw.slice(6));
          if (e.type === 'text') {
            reply += e.text;
            setItems((all) => all.at(-1)?.kind === 'bot'
              ? [...all.slice(0, -1), { kind: 'bot', text: (all.at(-1) as { text: string }).text + e.text }]
              : [...all, { kind: 'bot', text: e.text.trimStart() }]);
          } else if (e.type === 'tool_call') setItems((all) => [...all, { kind: 'tool', name: e.name, args: e.args }]);
          else if (e.type === 'tool_result') {
            setItems((all) => all.map((it) => (it.kind === 'tool' && it.name === e.name && it.result === undefined ? { ...it, result: e.result, ok: e.ok } : it)));
            refreshCart();
            if (e.ok && e.name === 'place_order') track(e.result.order_id);
          } else if (e.type === 'error') setItems((all) => [...all, { kind: 'bot', text: `Something went wrong: ${e.message}` }]);
        }
      }
      if (speak && reply) window.speechSynthesis.speak(new SpeechSynthesisUtterance(reply));
    } catch (err) {
      setItems((all) => [...all, { kind: 'bot', text: `Something went wrong: ${(err as Error).message}` }]);
    }
    setBusy(false);
  }

  function listen() {
    const Recognition = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
    if (!Recognition) return alert('Voice input is not supported in this browser');
    const r = new Recognition();
    r.lang = 'en-IN';
    // The transcript goes into the box so the user can check it before sending.
    r.onresult = (e: any) => setInput(e.results[0][0].transcript);
    r.start();
  }

  async function saveProfile(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    await api('/api/auth', 'PUT', profileFrom(new FormData(e.currentTarget)));
    reload();
    refreshCart();
  }

  return (
    <main className="shell">
      <header>
        <h2>Twiggy Genie</h2>
        <span>{user.email} · {user.city} · {user.diet}</span>
        <span>
          <button onClick={() => api('/api/chat', 'DELETE').then(() => setItems([]))}>New chat</button>{' '}
          <button onClick={() => api('/api/auth', 'POST', { action: 'logout' }).then(reload)}>Log out</button>
        </span>
      </header>
      <section className="panel">
        <div className="log" aria-live="polite">
          {!items.length && <p>Try: “something spicy under ₹300 in 30 minutes, no peanuts”</p>}
          {items.map((it, i) => it.kind === 'tool' ? (
            <details key={i}>
              <summary>{it.ok === false ? '✗' : it.result ? '✓' : '…'} {it.name}</summary>
              <pre>{JSON.stringify({ input: it.args, output: it.result }, null, 1)}</pre>
            </details>
          ) : <div key={i} className={`msg ${it.kind}`}>{it.text}</div>)}
          <div ref={end} />
        </div>
        <form className="row" onSubmit={(e) => { e.preventDefault(); send(input); }}>
          <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="What would you like?" aria-label="Message" maxLength={1000} />
          <button type="button" onClick={listen} aria-label="Speak">🎤</button>
          <button className="primary" disabled={busy}>Send</button>
        </form>
        <label><input type="checkbox" checked={speak} onChange={(e) => setSpeak(e.target.checked)} /> Read replies aloud</label>
      </section>
      <aside>
        <div className="panel">
          <h3>Cart</h3>
          {cart?.items.length ? (
            <>
              <strong>{cart.restaurant}</strong>
              {cart.items.map((i: any) => <div className="line" key={i.dish_id}><span>{i.qty} × {i.name}</span><span>₹{i.qty * i.price}</span></div>)}
              <div className="line"><strong>Total</strong><strong>₹{cart.total}</strong></div>
              {cart.over_budget && <p className="warn">Above your ₹{cart.budget} budget</p>}
            </>
          ) : <p>Your cart is empty.</p>}
          {order && <p>Latest order: <strong>{order.status.replaceAll('_', ' ')}</strong></p>}
        </div>
        <details className="panel">
          <summary>Profile</summary>
          <form className="auth" onSubmit={saveProfile}><ProfileFields user={user} /><button className="primary">Save</button></form>
        </details>
        <div className="panel">
          <button onClick={() => api('/api/token', 'POST').then((d) => setToken(d.token))}>Create MCP token</button>
          {token && <p>Shown once: <code>{token}</code></p>}
        </div>
      </aside>
    </main>
  );
}
