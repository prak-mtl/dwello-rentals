const EMAIL = 'support@dwello.in';
const Mail = () => (
  <a href={`mailto:${EMAIL}`} className="text-ink underline underline-offset-2 hover:text-primary focus-visible:rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
    {EMAIL}
  </a>
);

/** S27 Help and support, copy verbatim from the design. */
export function HelpPage() {
  return (
    <div className="max-w-[490px] text-ink">
      <h1 className="text-[24px] font-semibold leading-8 tracking-[-0.01em]">Help and support</h1>
      <p className="mt-1 text-[15px]">Reach us out at <Mail />.</p>
      <div className="mt-10 space-y-6 text-[19px] leading-6">
        <p>We're all ears <span aria-hidden>💙</span></p>
        <p>Something not working the way it should? Need a little help figuring things out? Or maybe you just want to share an idea, give us feedback, or tell us we're doing something right. We'd love to hear from you!</p>
        <p>Dwello is growing, and your thoughts help us make it better. Whether it's a problem we need to fix, an idea we should explore, or a little appreciation that makes our day, there's always room in our inbox for you.</p>
        <p>Drop us a note at <Mail />. Tell us what's on your mind, and we'll get back to you as soon as we can. <span aria-hidden>😊</span></p>
      </div>
    </div>
  );
}
