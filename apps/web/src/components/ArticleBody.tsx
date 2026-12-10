import { inlineParts, parseArticle } from '@lemonfizz/shared';
import { Fragment } from 'react';

/** Renders an article's safe formatting (headings, lists, bold, http(s) links). Never HTML. */
export function ArticleBody({ body }: { body: string }) {
  return (
    <div className="article-body">
      {parseArticle(body).map((block, i) => {
        const key = `${block.type}-${i}`;
        if (block.type === 'heading') {
          return block.level === 1 ? (
            <h2 key={key}>
              <Inline text={block.text} />
            </h2>
          ) : (
            <h3 key={key}>
              <Inline text={block.text} />
            </h3>
          );
        }
        if (block.type === 'list') {
          return (
            <ul key={key}>
              {block.items.map((item, j) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: list items have no ids and never reorder
                <li key={j}>
                  <Inline text={item} />
                </li>
              ))}
            </ul>
          );
        }
        return (
          <p key={key}>
            <Inline text={block.text} />
          </p>
        );
      })}
    </div>
  );
}

function Inline({ text }: { text: string }) {
  return (
    <>
      {inlineParts(text).map((part, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: parts of one line, in order
        <Fragment key={i}>
          {part.href ? (
            <a href={part.href} target="_blank" rel="noopener noreferrer">
              {part.bold ? <strong>{part.text}</strong> : part.text}
            </a>
          ) : part.bold ? (
            <strong>{part.text}</strong>
          ) : (
            part.text
          )}
        </Fragment>
      ))}
    </>
  );
}
