import type { Metadata } from "next";
import { headers } from "next/headers";
import "./globals.css";

const title = "LACUNA // DOBRA";
const description =
  "Dobre o espaço, feche trajetórias e colapse constelações hostis neste jogo de ação orbital.";

export async function generateMetadata(): Promise<Metadata> {
  const requestHeaders = await headers();
  const host = requestHeaders.get("x-forwarded-host") ?? requestHeaders.get("host");
  const protocol =
    requestHeaders.get("x-forwarded-proto") ??
    (host?.startsWith("localhost") ? "http" : "https");
  const origin = host ? `${protocol}://${host}` : "https://lacuna-dobra.openai.site";

  return {
    metadataBase: new URL(origin),
    title,
    description,
    applicationName: title,
    authors: [{ name: "LACUNA" }],
    keywords: ["jogo", "browser game", "canvas", "orbital", "arcade"],
    openGraph: {
      type: "website",
      title,
      description,
      siteName: title,
      images: [
        {
          url: new URL("/og.png", origin),
          width: 1672,
          height: 941,
          alt: "LACUNA // DOBRA — Dobre. Feche. Colapse.",
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [new URL("/og.png", origin)],
    },
  };
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="pt-BR">
      <body>{children}</body>
    </html>
  );
}
