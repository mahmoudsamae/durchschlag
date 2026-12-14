package durchschlag.tools;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;

/**
 * Container healthcheck without curl or a shell: GET the URL, exit 0 on 2xx, 1 otherwise.
 * Usage: java -cp /opt/tools/wrapper.jar durchschlag.tools.HealthCheck http://127.0.0.1:8082/health
 */
public final class HealthCheck {
  private HealthCheck() {}

  public static void main(String[] args) {
    try {
      HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build();
      HttpRequest request = HttpRequest.newBuilder(URI.create(args[0])).timeout(Duration.ofSeconds(5)).GET().build();
      int status = client.send(request, HttpResponse.BodyHandlers.discarding()).statusCode();
      System.exit(status >= 200 && status < 300 ? 0 : 1);
    } catch (Exception e) {
      System.exit(1);
    }
  }
}
