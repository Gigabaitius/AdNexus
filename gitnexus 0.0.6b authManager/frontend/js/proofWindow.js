// The reliability metric uses the submission date of the accepted evidence.
// Only the initial submission is restricted to the placement window.
export function proofWindow(start, end) {
  if (start === end) return 'Submit publication evidence on ' + start + ' UTC. Timing uses the submission date of the accepted version.';
  return 'On-time evidence · ' + start + ' UTC. Last day to submit · ' + end + ' UTC. Timing uses the submission date of the accepted version.';
}
