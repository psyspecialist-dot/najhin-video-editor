import { Nav, Footer } from './components/Nav';
import { Hero } from './sections/Hero';
import { Features } from './sections/Features';
import { RecorderSpotlight } from './sections/RecorderSpotlight';
import { Testimonials, Pricing } from './sections/Social';
import { DownloadCenter, Faq, FinalCta } from './sections/Download';
import { useReleases } from './lib/releases';
import { DownloadProvider } from './lib/download';

export function App() {
  const { data, error } = useReleases();
  return (
    <DownloadProvider manifest={data} error={error}>
    <div className="min-h-screen bg-[#0b0b12] text-zinc-200 antialiased selection:bg-fuchsia-500/40">
      <a href="#features" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-lg focus:bg-indigo-600 focus:px-3 focus:py-2 focus:text-white">Skip to content</a>
      <Nav />
      <main>
        <Hero releases={data} />
        <Features />
        <RecorderSpotlight />
        <Testimonials />
        <Pricing />
        <DownloadCenter releases={data} />
        <Faq />
        <FinalCta />
      </main>
      <Footer />
    </div>
    </DownloadProvider>
  );
}
