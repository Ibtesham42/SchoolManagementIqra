import { NextSteps } from "@/components/public/next-steps";
import { PageHeading } from "@/components/public/page-heading";

/** Unknown address, or something that is no longer published. */
export default function PublicNotFound() {
  return (
    <>
      <PageHeading title="Page not found" intro="The address may be mistyped, or the school may have taken this page down." />
      <div className="mx-auto w-full max-w-6xl px-4 py-9 md:py-14">
        <NextSteps
          lead="Try one of these instead."
          links={[
            { href: "/", label: "Home page" },
            { href: "/notices", label: "Notices" },
            { href: "/search", label: "Search the website" },
            { href: "/contact", label: "Contact the school" },
          ]}
        />
      </div>
    </>
  );
}
