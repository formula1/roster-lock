import { Link } from "react-router";
import { relayPath } from "../../config";

export function NotFound() {
  return (
    <div>
      <div>Not Found</div>
      <p>The page you are looking for does not exist.</p>
      <p><Link to={relayPath("") || "/"}>Go home</Link></p>
    </div>
  );
}
