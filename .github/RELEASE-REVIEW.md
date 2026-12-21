# Release review

Every release, patches included, is reviewed by several independent AI agents and then ruled on by a separate one, the judge. Nothing is released until the judge passes it. The full test suite still runs: tests show that what the author thought of works, and this review looks for what the author did not think of.

## 1. Reviewers

Run at least two for a small patch, and one per area for a feature release. The usual areas are:

| Area | Questions |
|---|---|
| **Capture** | Is every prompt, reply, tool call and cost stored once, whichever route sees it first, late, twice or only in part? Is anything credited to the wrong person or prompt? Can one bad record stop a sync? |
| **Figures** | Do the two halves of each percentage count the same thing? Does the same figure match on every page? Do hidden products, departments, date windows and minimum samples apply everywhere? |
| **Access and privacy** | Who can see what? Can a secret or personal data reach the database or a page? Do retention, erasure and clear-data cover every new table and column? |
| **Delivery and upgrade** | Can a message be sent twice or never? Is a failure visible to an admin? Do settings save, clear and take effect? Does an upgrade with data in it work? Is every statement in the docs true? |

Each reviewer:

- is a fresh agent that did not build the change, and is given the area and the questions, never the author's conclusions;
- reads the whole of the files behind the change, not only the diff;
- tries to break it: two sessions at once, records arriving late, twice or out of order, a refused API call, odd or missing fields, very large values, window edges, someone with no department;
- proves each bug with a failing test, and lists anything it could not prove separately;
- changes nothing in the repository.

## 2. Judge

The judge is another fresh agent, neither the author nor a reviewer. It receives the change, the reviewers' reports and this page. It:

- checks every finding against the code, and marks it confirmed, wrong or unproven, with how serious it is;
- names any part of the change that no reviewer covered;
- checks that each fixed bug has a test that fails without the fix;
- answers **release** or **do not release**, with its reasons.

Any open bug that loses or miscounts activity, shows a wrong figure, exposes data or breaks an upgrade means **do not release**.

## 3. Fix and review again

Fixes can add bugs. The changed code goes back to fresh reviewers and the judge, until the judge answers **release**. The maintainer then decides, with the judge's reasons and anything left open in front of them.

## 4. Record

The release's pull request says how many reviewers ran and on which areas, how many bugs they proved, the judge's answer, and anything left open.
