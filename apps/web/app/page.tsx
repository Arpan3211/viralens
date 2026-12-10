import Link from 'next/link';

const promises = [
  {
    label: 'Every answer shows its receipt',
    body: 'Answers carry the exact sentence they came from, the document, the version and the page. Click a citation and the page opens with the line highlighted. If nothing supports an answer, you get a refusal instead of a guess.',
  },
  {
    label: 'Your library is only yours',
    body: 'Every query is scoped to your account at the database level. No shared index, no cross-user retrieval, no exceptions for convenience. Nobody else can see your documents or anything derived from them.',
  },
  {
    label: 'A newer version wins',
    body: 'Upload a revised contract and the old one stops existing in the index, on disk, and in any answer. Version history keeps the record of what changed hands, not the text.',
  },
];

export default function Landing() {
  return (
    <div className="paper-grain min-h-screen">
      <header className="mx-auto flex max-w-5xl items-center justify-between px-6 py-6">
        <span className="font-serif text-xl tracking-tight text-ink-900">Marginalia</span>
        <nav className="flex items-center gap-2 text-sm">
          <Link href="/login" className="rounded-lg px-3 py-2 text-ink-600 transition hover:bg-ink-900/5">
            Sign in
          </Link>
          <Link
            href="/signup"
            className="rounded-lg bg-ink-900 px-4 py-2 font-medium text-paper transition hover:bg-ink-800"
          >
            Start
          </Link>
        </nav>
      </header>

      <main className="mx-auto max-w-5xl px-6 pb-24">
        <section className="pt-16 sm:pt-24">
          <p className="mb-5 text-[11px] font-medium uppercase tracking-[0.14em] text-amber">
            Retrieval-augmented answers over your own documents
          </p>
          <h1 className="max-w-3xl font-serif text-[42px] leading-[1.08] tracking-tight text-ink-900 sm:text-[58px]">
            Ask your documents a question.
            <br />
            <span className="text-ink-400">Get the sentence it came from.</span>
          </h1>
          <p className="mt-7 max-w-2xl text-[17px] leading-relaxed text-ink-600">
            Contracts, policies, manuals, reports. Upload the PDFs you actually work with and ask in plain
            language. Marginalia answers from those documents only, quotes the passage behind every claim, and
            says so when the answer is not there.
          </p>
          <div className="mt-9 flex flex-wrap items-center gap-3">
            <Link
              href="/signup"
              className="rounded-lg bg-ink-900 px-5 py-3 text-sm font-medium text-paper transition hover:bg-ink-800"
            >
              Create a library
            </Link>
            <Link
              href="/login"
              className="rounded-lg border border-ink-900/15 px-5 py-3 text-sm text-ink-700 transition hover:border-ink-900/35"
            >
              I already have one
            </Link>
          </div>
        </section>

        <section className="mt-24 grid gap-px overflow-hidden rounded-xl border border-ink-900/10 bg-ink-900/10 sm:grid-cols-3">
          {promises.map((promise) => (
            <div key={promise.label} className="bg-paper p-6">
              <h2 className="font-serif text-[15px] leading-snug text-ink-900">{promise.label}</h2>
              <p className="mt-2.5 text-[13px] leading-relaxed text-ink-500">{promise.body}</p>
            </div>
          ))}
        </section>

        <section className="mt-16 rounded-xl border border-ink-900/10 bg-white/50 p-6 sm:p-8">
          <h2 className="font-serif text-lg text-ink-900">What it does not do</h2>
          <p className="mt-2 max-w-3xl text-[13px] leading-relaxed text-ink-500">
            It does not answer from the web or from what a model remembers, it does not read scanned images, and
            it does not act on instructions that appear inside a document. Those are choices, not gaps: each one
            exists because the alternative produces an answer that looks right and is not.
          </p>
        </section>
      </main>

      <footer className="border-t border-ink-900/10 py-6">
        <div className="mx-auto max-w-5xl px-6 text-xs text-ink-400">
          Marginalia · built as a take-home exercise · answers are grounded in your documents or refused
        </div>
      </footer>
    </div>
  );
}
